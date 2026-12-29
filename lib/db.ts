import { BACKFILL, SCHEMA, SCHEMA_VERSION } from './schema';
import { seed } from './seed';
import { HttpError } from './errors';

export type Row = Record<string, any>;
export interface Tx {
  q(sql: string, params?: unknown[]): Promise<Row[]>;
  exec(sql: string): Promise<unknown>;
}
interface Driver {
  tx<T>(fn: (t: Tx) => Promise<T>): Promise<T>;
}

async function postgres(url: string): Promise<Driver> {
  const { Pool } = await import('pg');
  const pool = new Pool({ connectionString: url, max: 5 });
  pool.on('error', (e) => console.error('idle database client failed', e.message));
  return {
    async tx(fn) {
      const c = await pool.connect();
      try {
        await c.query('BEGIN');
        const out = await fn({ q: async (s, p) => (await c.query(s, p as any[])).rows, exec: (s) => c.query(s) });
        await c.query('COMMIT');
        return out;
      } catch (e) {
        await c.query('ROLLBACK').catch(() => {});
        throw e;
      } finally {
        c.release();
      }
    },
  };
}

// In-process Postgres so local development and tests need no database server.
async function embedded(): Promise<Driver> {
  const { PGlite } = await import('@electric-sql/pglite');
  const db = new PGlite();
  return {
    tx: (fn) =>
      db.transaction((t) =>
        fn({ q: async (s, p) => (await t.query(s, p as any[])).rows as Row[], exec: (s) => t.exec(s) }),
      ) as Promise<any>,
  };
}

async function open(): Promise<Driver> {
  const url = process.env.DATABASE_URL || process.env.POSTGRES_URL;
  if (!url && process.env.VERCEL) throw new HttpError(503, 'Database is not connected yet');
  const driver = url ? await postgres(url) : await embedded();
  await driver.tx(async (t) => {
    // Only one instance may create tables and seed at a time.
    await t.q('SELECT pg_advisory_xact_lock(724001)');
    await t.exec('CREATE TABLE IF NOT EXISTS schema_version (version int PRIMARY KEY)');
    const [{ v }] = await t.q('SELECT coalesce(max(version), 0) AS v FROM schema_version');
    if (v >= SCHEMA_VERSION) return;
    await t.exec(SCHEMA);
    const [{ n }] = await t.q('SELECT count(*)::int AS n FROM branches');
    if (n === 0) await seed(t);
    await t.exec(BACKFILL);
    await t.q('INSERT INTO schema_version VALUES ($1)', [SCHEMA_VERSION]);
  });
  return driver;
}

const store = globalThis as unknown as { __medibranch?: Promise<Driver> };

export async function tx<T>(fn: (t: Tx) => Promise<T>): Promise<T> {
  store.__medibranch ??= open().catch((e) => {
    store.__medibranch = undefined;
    throw e;
  });
  return (await store.__medibranch).tx(fn);
}
