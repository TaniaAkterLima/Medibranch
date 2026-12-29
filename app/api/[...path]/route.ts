import { after, NextResponse, type NextRequest } from 'next/server';
import { ZodError } from 'zod';
import { currentUser, login, logout, register } from '@/lib/auth';
import { HttpError } from '@/lib/errors';
import { openapi, PUBLIC, ROUTES } from '@/lib/routes';
import { drainOutbox } from '@/lib/services';

export const dynamic = 'force-dynamic';
const COOKIE = 'mb_session';

async function readJson(req: NextRequest) {
  const text = await req.text();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(400, 'Body is not valid JSON');
  }
}

function withSession(token: string) {
  const res = NextResponse.json({ ok: true });
  res.cookies.set(COOKIE, token, { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', path: '/', maxAge: 12 * 3600 });
  return res;
}

async function handle(req: NextRequest, path: string[]) {
  const url = '/' + path.join('/');
  const call = `${req.method} ${url}`;
  const token = req.cookies.get(COOKIE)?.value;
  if (call === 'GET /openapi') return NextResponse.json(openapi());
  if (call === 'POST /auth/login') {
    const b = PUBLIC.login.parse(await readJson(req));
    return withSession(await login(b.email, b.password));
  }
  if (call === 'POST /auth/register') return withSession(await register(PUBLIC.register.parse(await readJson(req))));
  if (call === 'POST /auth/logout') {
    if (token) await logout(token);
    const res = NextResponse.json({ ok: true });
    res.cookies.delete(COOKIE);
    return res;
  }
  const user = await currentUser(token);
  if (call === 'GET /me') return NextResponse.json(user);
  if (!user) throw new HttpError(401, 'Please sign in');

  const num = path.find((p) => /^\d{1,9}$/.test(p));
  const route = ROUTES[call] ?? (num && ROUTES[`${req.method} ${url.replace(`/${num}`, '/:id')}`]);
  if (!route) throw new HttpError(404, 'Not found');
  if (!route.roles.includes(user.role)) throw new HttpError(403, 'Your role cannot do this');
  const raw = req.method === 'GET' ? Object.fromEntries(req.nextUrl.searchParams) : await readJson(req);
  const out = await route.run(user, route.input!.parse(raw), Number(num));
  if (req.method === 'POST') after(() => drainOutbox().catch((e) => console.error('outbox relay failed, will retry on the next change', e.message)));
  return NextResponse.json(out);
}

async function safely(req: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  try {
    return await handle(req, (await ctx.params).path);
  } catch (e: any) {
    if (e instanceof HttpError) return NextResponse.json({ error: e.message }, { status: e.status });
    if (e instanceof ZodError) return NextResponse.json({ error: e.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') }, { status: 400 });
    if (e?.code === '23505') return NextResponse.json({ error: 'Someone else made this change first. Please refresh.' }, { status: 409 });
    if (e?.code === '23503') return NextResponse.json({ error: 'A linked record does not exist' }, { status: 400 });
    console.error(e);
    return NextResponse.json({ error: 'Something went wrong. Nothing was saved.' }, { status: 500 });
  }
}
export { safely as GET, safely as POST };
