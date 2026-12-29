import { z } from 'zod';
import type { User } from './auth';
import * as s from './services';

const id = z.coerce.number().int().positive();
const date = z.iso.date();
const key = z.string().min(8).max(100);
const password = z.string().min(8).max(200);
const money = z.number().positive().max(10_000_000).multipleOf(0.01);
const reason = z.string().trim().min(3).max(300);

interface Route { summary: string; roles: string[]; input?: z.ZodObject<any>; run: (u: User, input: any, id: number) => Promise<unknown> }
const route = <T extends z.ZodObject<any>>(summary: string, roles: string[], input: T, run: (u: User, b: z.infer<T>, id: number) => Promise<unknown>): Route => ({ summary, roles, input, run });
const none = z.object({});
const P = 'patient', R = 'receptionist', D = 'doctor', L = 'lab_tech', A = 'pathologist', C = 'cashier', M = 'manager';

/** Single source of truth for access rules, validation and the API docs. */
export const ROUTES: Record<string, Route> = {
  'GET /doctors': route('List doctors', [P, R, D, M], none, () => s.listDoctors()),
  'GET /tests': route('List lab tests', [R, L, A, M], none, () => s.listTests()),
  'GET /patients': route('Find patients in any branch by MRN, phone or name', [R], z.object({ search: z.string().trim().min(2).max(60) }), (_, b) => s.findPatients(b.search)),
  'GET /slots': route('Slots for a doctor on a date', [P, R], z.object({ doctorId: id, date }), (u, b) => s.listSlots(u, b.doctorId, b.date)),
  'POST /slots/:id/hold': route('Hold a slot for five minutes', [P], none, (u, _, i) => s.holdSlot(u, i)),
  'GET /appointments': route('Own appointments, or the branch list for staff', [P, R, M], none, (u) => s.listAppointments(u)),
  'POST /appointments': route('Book a slot. 409 if it was taken first', [P, R], z.object({ slotId: id, patientId: id.optional(), idempotencyKey: key }), (u, b) => s.book(u, b)),
  'POST /appointments/:id/cancel': route('Cancel a booking', [P, R], none, (u, _, i) => s.cancelAppointment(u, i)),
  'POST /appointments/:id/check-in': route('Check in and issue a queue token', [R], none, (u, _, i) => s.checkIn(u, i)),
  'GET /queue': route('Live queue for a doctor today', [R, D, M], z.object({ doctorId: id }), (u, b) => s.getQueue(u, b.doctorId)),
  'GET /queue/mine': route('Own token, people ahead and serving number', [P], none, (u) => s.myQueue(u)),
  'POST /queue/next': route('Finish the current token and call the next', [R, D], z.object({ doctorId: id, currentTokenId: id.nullable(), mark: z.enum(['done', 'skipped']) }), (u, b) => s.callNext(u, b)),
  'POST /schedule/cancel-day': route('Cancel a day and notify every booked patient', [R, D, M], z.object({ doctorId: id, date, reason }), (u, b) => s.cancelDay(u, b)),
  'GET /lab': route('Lab orders; patients see results only once published', [P, L, A, M], none, (u) => s.listLab(u)),
  'POST /lab': route('Order a test and create its invoice', [R], z.object({ patientId: id, testId: id }), (u, b) => s.orderTest(u, b)),
  'POST /lab/:id': route('Move a sample forward, return it, or correct a published report', [L, A], z.object({ action: z.enum(['collect', 'receive', 'process', 'enter', 'approve', 'return', 'amend']), version: z.number().int(), text: z.string().trim().max(2000).optional() }), (u, b, i) => s.moveLab(u, i, b)),
  'GET /invoices': route('Invoices', [P, C, M], none, (u) => s.listInvoices(u)),
  'POST /invoices/:id/payments': route('Record a payment or refund', [C], z.object({ kind: z.enum(['payment', 'refund']), amount: money, method: z.enum(['cash', 'card', 'mobile_banking']), reason: reason.optional(), idempotencyKey: key }), (u, b, i) => s.pay(u, i, b)),
  'POST /invoices/:id/discount': route('Set a discount', [M], z.object({ amount: money, reason }), (u, b, i) => s.discount(u, i, b)),
  'GET /notifications': route('Messages sent to the patient', [P], none, (u) => s.myNotifications(u)),
  'GET /overview': route('Branch performance today', [M], none, () => s.overview()),
  'GET /lab/:id': route('Latest published version of a report. Each opening is logged', [P, L, A, M], none, (u, _, i) => s.getReport(u, i)),
  'GET /finance': route('Billing and collections by branch between two dates', [M], z.object({ from: date, to: date }), (_, b) => s.finance(b)),
  'GET /staff': route('Staff accounts', [M], none, () => s.listStaff()),
  'POST /staff': route('Create a staff account', [M], z.object({ name: z.string().trim().min(2).max(100), email: z.email(), password, role: z.enum([R, L, A, C, M]), branchId: id.optional() }), (u, b) => s.createStaff(u, b)),
  'POST /staff/:id': route('Disable or enable an account, or reset its password', [M], z.object({ active: z.boolean().optional(), password: password.optional(), reason }), (u, b, i) => s.updateStaff(u, i, b)),
  'POST /account/password': route('Change own password and sign out everywhere', [P, R, D, L, A, C, M], z.object({ current: z.string().max(200), next: password }), (u, b) => s.changePassword(u, b)),
  'GET /audit': route('Who changed what, and why', [M], none, () => s.auditTrail()),
};

export const PUBLIC = {
  login: z.object({ email: z.email(), password: z.string().min(1).max(200) }),
  register: z.object({ name: z.string().trim().min(2).max(100), phone: z.string().regex(/^01\d{9}$/, 'Use an 11 digit number starting with 01'), email: z.email(), password: z.string().min(8).max(200) }),
};

export function openapi() {
  const paths: Record<string, any> = {};
  const add = (method: string, path: string, op: object) => ((paths[path] ??= {})[method] = op);
  const responses = { 200: { description: 'OK' }, 400: { description: 'Invalid input' }, 401: { description: 'Not signed in' }, 403: { description: 'Not allowed' }, 409: { description: 'Conflicts with a newer change' } };
  const body = (schema: z.ZodType) => ({ required: true, content: { 'application/json': { schema: z.toJSONSchema(schema, { io: 'input', target: 'openapi-3.0', unrepresentable: 'any' }) } } });
  for (const [name, schema] of Object.entries(PUBLIC)) add('post', `/api/auth/${name}`, { summary: name, requestBody: body(schema), responses });
  for (const [k, r] of Object.entries(ROUTES)) {
    const [method, path] = k.split(' ');
    const get = method === 'GET';
    add(method.toLowerCase(), '/api' + path.replace(':id', '{id}'), {
      summary: r.summary, description: `Roles: ${r.roles.join(', ')}`, responses,
      parameters: [
        ...(path.includes(':id') ? [{ name: 'id', in: 'path', required: true, schema: { type: 'integer' } }] : []),
        ...(get ? Object.keys(r.input!.shape).map((name) => ({ name, in: 'query', required: true, schema: { type: 'string' } })) : []),
      ],
      ...(!get && Object.keys(r.input!.shape).length ? { requestBody: body(r.input!) } : {}),
    });
  }
  return { openapi: '3.0.3', info: { title: 'Medibranch API', version: '1.0.0', description: 'Sign in through /api/auth/login first; the session cookie is sent automatically.' }, paths };
}
