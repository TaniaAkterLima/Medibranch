import { createHash, randomBytes } from 'node:crypto';
import { tx, type Tx } from './db';
import { HttpError } from './errors';
import { hashPassword, verifyPassword } from './password';

export interface User { id: number; full_name: string; role: string; branch_id: number | null; patient_id: number | null; doctor_id: number | null }
const digest = (s: string) => createHash('sha256').update(s).digest('hex');

async function startSession(t: Tx, userId: number) {
  const token = randomBytes(32).toString('hex');
  await t.q(`INSERT INTO sessions VALUES ($1,$2,now() + interval '12 hours')`, [digest(token), userId]);
  return token;
}

export async function login(email: string, password: string) {
  // The failure counter has to commit, so a bad password is returned rather than thrown inside the transaction.
  const token = await tx(async (t) => {
    const [u] = await t.q('SELECT *, coalesce(locked_until > now(), false) AS locked FROM users WHERE email=$1 FOR UPDATE', [email.toLowerCase()]);
    if (!u || !u.active) return null;
    if (u.locked) throw new HttpError(429, 'Too many attempts. Try again in a minute.');
    if (!verifyPassword(password, u.password_hash)) {
      await t.q(
        `UPDATE users SET locked_until = CASE WHEN failed_logins >= 4 THEN now() + interval '1 minute' END,
           failed_logins = CASE WHEN failed_logins >= 4 THEN 0 ELSE failed_logins + 1 END WHERE id=$1`, [u.id]);
      return null;
    }
    await t.q('UPDATE users SET failed_logins=0, locked_until=NULL WHERE id=$1', [u.id]);
    return startSession(t, u.id);
  });
  if (!token) throw new HttpError(401, 'Email or password is incorrect');
  return token;
}

export function register(b: { name: string; phone: string; email: string; password: string }) {
  return tx(async (t) => {
    const taken = await t.q('SELECT 1 FROM patients WHERE phone=$1 UNION ALL SELECT 1 FROM users WHERE email=$2', [b.phone, b.email.toLowerCase()]);
    if (taken.length) throw new HttpError(409, 'These details are already registered. Sign in, or ask any branch to look up your record.');
    const [u] = await t.q(`INSERT INTO users (email,password_hash,full_name,role) VALUES ($1,$2,$3,'patient') RETURNING id`, [b.email.toLowerCase(), hashPassword(b.password), b.name]);
    await t.q(`INSERT INTO patients (mrn, full_name, phone, user_id) VALUES ('MB-' || (200000 + $1::int), $2, $3, $1::int)`, [u.id, b.name, b.phone]);
    return startSession(t, u.id);
  });
}

export async function currentUser(token?: string): Promise<User | null> {
  if (!token) return null;
  const rows = await tx((t) => t.q(
    `SELECT u.id, u.full_name, u.role, u.branch_id, p.id AS patient_id, d.id AS doctor_id
       FROM sessions s JOIN users u ON u.id=s.user_id LEFT JOIN patients p ON p.user_id=u.id LEFT JOIN doctors d ON d.user_id=u.id
      WHERE s.token_hash=$1 AND s.expires_at > now() AND u.active`, [digest(token)]));
  return (rows[0] as User) ?? null;
}

export const logout = (token: string) => tx((t) => t.q('DELETE FROM sessions WHERE token_hash=$1', [digest(token)]));
