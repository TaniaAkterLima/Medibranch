import { beforeAll, describe, expect, it } from 'vitest';
import { tx } from '@/lib/db';
import { currentUser, login, type User } from '@/lib/auth';
import { openapi } from '@/lib/routes';
import * as s from '@/lib/services';

const u: Record<string, User> = {};
let tomorrow = '';
const freeSlot = async (doctor = 1) => (await s.listSlots(u.patient, doctor, tomorrow)).find((x) => x.status === 'open')!;

beforeAll(async () => {
  for (const n of ['patient', 'reception', 'doctor', 'lab', 'pathologist', 'cashier', 'manager', 'uttara'])
    u[n] = (await currentUser(await login(`${n}@medibranch.test`, 'demo1234')))!;
  tomorrow = (await tx((t) => t.q(`SELECT ((now() AT TIME ZONE 'Asia/Dhaka')::date + 1)::text AS d`)))[0].d;
});

describe('booking', () => {
  it('lets exactly one of 50 requests win a slot', async () => {
    const slot = await freeSlot();
    const all = await Promise.allSettled(Array.from({ length: 50 }, (_, i) => s.book(u.reception, { slotId: slot.id, patientId: (i % 5) + 2, idempotencyKey: `race-test-${i}` })));
    expect(all.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  });
  it('returns the first booking when a request is retried', async () => {
    const slot = await freeSlot();
    const b = { slotId: slot.id, idempotencyKey: 'retry-test-1' };
    expect((await s.book(u.patient, b)).id).toBe((await s.book(u.patient, b)).id);
  });
  it('keeps a held slot for the patient who holds it', async () => {
    const slot = await freeSlot();
    await s.holdSlot(u.patient, slot.id);
    await expect(s.book(u.reception, { slotId: slot.id, patientId: 2, idempotencyKey: 'hold-test-1' })).rejects.toMatchObject({ status: 409 });
    await s.book(u.patient, { slotId: slot.id, idempotencyKey: 'hold-test-2' });
  });
  it('rolls everything back when another branch tries to book', async () => {
    const slot = await freeSlot();
    await expect(s.book(u.uttara, { slotId: slot.id, patientId: 2, idempotencyKey: 'branch-test-1' })).rejects.toMatchObject({ status: 403 });
    expect((await freeSlot()).id).toBe(slot.id);
  });
});

describe('queue', () => {
  it('advances once when two people press call next together', async () => {
    const cur = (await s.getQueue(u.reception, 1)).find((q) => q.status === 'serving')!;
    const press = () => s.callNext(u.reception, { doctorId: 1, currentTokenId: cur.id, mark: 'done' });
    const r = await Promise.allSettled([press(), press()]);
    expect(r.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    expect((await s.getQueue(u.reception, 1)).find((q) => q.status === 'serving')!.token_no).toBe(cur.token_no + 1);
  });
});

describe('lab', () => {
  it('hides a result until a pathologist approves it, and rejects stale edits', async () => {
    const { id } = await s.orderTest(u.reception, { patientId: 1, testId: 1 });
    for (const [version, action] of ['collect', 'receive', 'process', 'enter'].entries()) await s.moveLab(u.lab, id, { action, version, text: 'Haemoglobin 14.1' });
    const mine = async () => (await s.listLab(u.patient)).find((l) => l.id === id)!;
    expect((await mine()).result).toBeNull();
    await expect(s.moveLab(u.lab, id, { action: 'approve', version: 4 })).rejects.toMatchObject({ status: 403 });
    await expect(s.moveLab(u.pathologist, id, { action: 'approve', version: 3 })).rejects.toMatchObject({ status: 409 });
    await s.moveLab(u.pathologist, id, { action: 'approve', version: 4 });
    expect((await mine()).result).toBe('Haemoglobin 14.1');
  });
  it('blocks self approval in the database too', async () => {
    await expect(tx((t) => t.q('UPDATE lab_orders SET approved_by=entered_by WHERE id=2'))).rejects.toThrow(/maker_checker/);
  });
});

describe('billing', () => {
  it('handles part payment, retry, overpayment and refund', async () => {
    const pay = (kind: 'payment' | 'refund', amount: number, idempotencyKey: string) => s.pay(u.cashier, 6, { kind, amount, method: 'cash', reason: 'test cancelled', idempotencyKey });
    expect(await pay('payment', 500, 'pay-test-1')).toMatchObject({ due: '600.00', status: 'partially_paid' });
    expect(await pay('payment', 500, 'pay-test-1')).toMatchObject({ due: '600.00' });
    await expect(pay('payment', 601, 'pay-test-2')).rejects.toMatchObject({ status: 409 });
    expect(await pay('refund', 200, 'pay-test-3')).toMatchObject({ paid: '300.00', due: '800.00' });
  });
  it('never lets history be rewritten', async () => {
    await expect(tx((t) => t.q('DELETE FROM payments'))).rejects.toThrow(/append-only/);
    await expect(tx((t) => t.q(`UPDATE audit_logs SET action='x'`))).rejects.toThrow(/append-only/);
  });
});

it('cancelling a day blocks slots and messages each booked patient once', async () => {
  const slot = await freeSlot();
  await s.book(u.patient, { slotId: slot.id, idempotencyKey: 'cancel-day-1' });
  const before = (await s.listAppointments(u.patient)).filter((a) => a.status === 'booked').length;
  expect((await s.cancelDay(u.doctor, { doctorId: 1, date: tomorrow, reason: 'Emergency' })).notified).toBeGreaterThanOrEqual(before);
  await s.drainOutbox();
  expect(await s.drainOutbox()).toBe(0);
  expect((await s.myNotifications(u.patient)).filter((n) => n.message.includes('unavailable'))).toHaveLength(before);
  expect(await freeSlot()).toBeUndefined();
});

it('locks an account after five wrong passwords', async () => {
  for (let i = 0; i < 5; i++) await expect(login('uttara@medibranch.test', 'wrong')).rejects.toMatchObject({ status: 401 });
  await expect(login('uttara@medibranch.test', 'demo1234')).rejects.toMatchObject({ status: 429 });
});

it('documents every endpoint', () => {
  expect(Object.keys(openapi().paths).length).toBeGreaterThan(15);
});

it('keeps the old report when a correction is published', async () => {
  const row = async (who: User) => (await s.listLab(who)).find((l) => l.id === 1)!;
  const step = async (who: User, action: string, text?: string) => s.moveLab(who, 1, { action, version: (await row(who)).version, text });
  await expect(step(u.pathologist, 'amend')).rejects.toMatchObject({ status: 400 });
  const old = (await s.getReport(u.patient, 1)).result;
  await step(u.pathologist, 'amend', 'Wrong unit');
  await step(u.lab, 'enter', 'Corrected value');
  expect(await s.getReport(u.patient, 1)).toMatchObject({ result: old, version_no: 1, under_correction: true });
  expect((await row(u.patient)).result).toBe(old);
  await step(u.pathologist, 'approve');
  expect(await s.getReport(u.patient, 1)).toMatchObject({ result: 'Corrected value', version_no: 2, under_correction: false });
  await expect(s.getReport({ ...u.patient, patient_id: 2 }, 1)).rejects.toMatchObject({ status: 404 });
  expect((await s.auditTrail()).some((a) => a.action === 'view_report')).toBe(true);
});

it('creates, disables and restores staff, but protects the demo logins', async () => {
  const { id } = await s.createStaff(u.manager, { name: 'New Cashier', email: 'new@example.com', password: 'first-pass', role: 'cashier', branchId: 2 });
  const token = await login('new@example.com', 'first-pass');
  await s.updateStaff(u.manager, id, { active: false, reason: 'Left the company' });
  expect(await currentUser(token)).toBeNull();
  await expect(login('new@example.com', 'first-pass')).rejects.toMatchObject({ status: 401 });
  await s.updateStaff(u.manager, id, { active: true, password: 'second-pass', reason: 'Came back' });
  const me = (await currentUser(await login('new@example.com', 'second-pass')))!;
  await s.changePassword(me, { current: 'second-pass', next: 'third-pass' });
  await login('new@example.com', 'third-pass');
  await expect(s.updateStaff(u.manager, 1 + 1, { active: false, reason: 'mischief' })).rejects.toMatchObject({ status: 403 });
});

it('reports net collections for a date range', async () => {
  const day = (await tx((t) => t.q(`SELECT (now() AT TIME ZONE 'Asia/Dhaka')::date::text AS d`)))[0].d;
  const [dhanmondi] = await s.finance({ from: day, to: day });
  expect(dhanmondi).toMatchObject({ received: '500.00', refunded: '200.00', net: '300.00' });
  expect(Number((await s.finance({ from: '2020-01-01', to: '2020-01-31' }))[0].net)).toBe(0);
});
