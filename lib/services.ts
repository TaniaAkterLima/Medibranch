import { randomBytes } from 'node:crypto';
import { tx, type Tx } from './db';
import type { User } from './auth';
import { HttpError } from './errors';
import { hashPassword, verifyPassword } from './password';
import { ensureSlots, SLOT_DAY, TODAY } from './slots';

const audit = (t: Tx, u: User, branch: number | null, action: string, entity: string, id: number | null, detail: unknown = {}, reason: string | null = null) =>
  t.q('INSERT INTO audit_logs (actor_id,branch_id,action,entity,entity_id,detail,reason) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7)', [u.id, branch, action, entity, id, JSON.stringify(detail), reason]);
const notify = (t: Tx, patient: number, message: string) => t.q('INSERT INTO outbox_events (patient_id,message) VALUES ($1,$2)', [patient, message]);

/** Staff tied to a branch may only touch that branch; a null branch_id means all branches. */
function inBranch(u: User, branch: number) {
  if (u.branch_id !== null && u.branch_id !== branch) throw new HttpError(403, 'This record belongs to another branch');
}

/** Relays committed events to the simulated SMS gateway. SKIP LOCKED lets several workers run safely. */
export const drainOutbox = () => tx(async (t) => {
  const events = await t.q('SELECT * FROM outbox_events WHERE processed_at IS NULL ORDER BY id LIMIT 50 FOR UPDATE SKIP LOCKED');
  for (const e of events) {
    await t.q('INSERT INTO notifications (event_id,patient_id,message) VALUES ($1,$2,$3) ON CONFLICT (event_id) DO NOTHING', [e.id, e.patient_id, e.message]);
    await t.q('UPDATE outbox_events SET processed_at=now() WHERE id=$1', [e.id]);
  }
  return events.length;
});

export const listDoctors = () => tx((t) => t.q('SELECT id, full_name, specialty, fee, avg_minutes FROM doctors ORDER BY id'));
export const listTests = () => tx((t) => t.q('SELECT id, code, name, price, tat_hours FROM tests ORDER BY id'));
export const findPatients = (search: string) => tx((t) => t.q(
  `SELECT id, mrn, full_name, phone FROM patients WHERE mrn ILIKE $1 OR phone LIKE $1 OR full_name ILIKE $1 ORDER BY id LIMIT 20`, [`%${search}%`]));

export const listSlots = (u: User, doctorId: number, date: string) => tx(async (t) => {
  const [{ ok }] = await t.q(`SELECT $1::date BETWEEN ${TODAY} AND ${TODAY} + 30 AS ok`, [date]);
  if (!ok) throw new HttpError(400, 'Booking is open for the next 30 days');
  await ensureSlots(t, date);
  return t.q(
    `SELECT s.id, to_char(s.start_at AT TIME ZONE 'Asia/Dhaka','HH12:MI AM') AS time, b.name AS branch, s.branch_id,
            CASE WHEN s.status='held' AND s.held_until < now() THEN 'open' WHEN s.status='held' AND s.held_by=$3 THEN 'mine' ELSE s.status END AS status
       FROM slots s JOIN branches b ON b.id=s.branch_id WHERE s.doctor_id=$1 AND ${SLOT_DAY}=$2::date AND s.start_at > now() ORDER BY s.start_at`, [doctorId, date, u.patient_id]);
});

export const holdSlot = (u: User, slotId: number) => tx(async (t) => {
  await t.q(`UPDATE slots SET status='open', held_by=NULL, held_until=NULL WHERE status='held' AND held_by=$1 AND id<>$2`, [u.patient_id, slotId]);
  const [s] = await t.q(
    `UPDATE slots SET status='held', held_by=$2, held_until=now() + interval '5 minutes'
      WHERE id=$1 AND start_at > now() AND (status='open' OR (status='held' AND (held_by=$2 OR held_until < now()))) RETURNING id, held_until`, [slotId, u.patient_id]);
  if (!s) throw new HttpError(409, 'Someone else just took this slot. Please pick another.');
  return s;
});

export const book = (u: User, b: { slotId: number; patientId?: number; idempotencyKey: string }) => tx(async (t) => {
  const patient = u.role === 'patient' ? u.patient_id : b.patientId;
  if (!patient) throw new HttpError(400, 'Choose a patient');
  const replay = () => t.q('SELECT id, status FROM appointments WHERE idempotency_key=$1 AND patient_id=$2 AND slot_id=$3', [b.idempotencyKey, patient, b.slotId]);
  const [before] = await replay();
  if (before) return before;
  // The whole double-booking guarantee: one conditional update, one winner.
  const [s] = await t.q(
    `UPDATE slots SET status='booked', held_by=NULL, held_until=NULL
      WHERE id=$1 AND start_at > now() AND (status='open' OR (status='held' AND (held_by=$2 OR held_until < now()))) RETURNING *`, [b.slotId, patient]);
  if (!s) {
    const [again] = await replay();
    if (again) return again;
    throw new HttpError(409, 'This slot is no longer available. Please pick another.');
  }
  if (u.role !== 'patient') inBranch(u, s.branch_id);
  const [a] = await t.q('INSERT INTO appointments (slot_id,patient_id,idempotency_key,booked_by) VALUES ($1,$2,$3,$4) RETURNING id, status', [s.id, patient, b.idempotencyKey, u.id]);
  const [d] = await t.q('SELECT full_name, fee FROM doctors WHERE id=$1', [s.doctor_id]);
  await t.q('INSERT INTO invoices (patient_id,branch_id,appointment_id,description,total) VALUES ($1,$2,$3,$4,$5)', [patient, s.branch_id, a.id, `Consultation: ${d.full_name}`, d.fee]);
  await audit(t, u, s.branch_id, 'book', 'appointment', a.id, { slot: s.id });
  await notify(t, patient, `Your appointment with ${d.full_name} is confirmed.`);
  return a;
});

export const listAppointments = (u: User) => tx((t) => t.q(
  `SELECT a.id, a.status, p.full_name AS patient, p.mrn, d.full_name AS doctor, d.id AS doctor_id, b.name AS branch,
          to_char(s.start_at AT TIME ZONE 'Asia/Dhaka','DD Mon, HH12:MI AM') AS time, ${SLOT_DAY} = ${TODAY} AS today
     FROM appointments a JOIN slots s ON s.id=a.slot_id JOIN patients p ON p.id=a.patient_id JOIN doctors d ON d.id=s.doctor_id JOIN branches b ON b.id=s.branch_id
    WHERE CASE WHEN $1::int IS NOT NULL THEN a.patient_id=$1 ELSE ${SLOT_DAY} >= ${TODAY} AND ($2::int IS NULL OR s.branch_id=$2) END
    ORDER BY s.start_at DESC LIMIT 100`, [u.role === 'patient' ? u.patient_id : null, u.branch_id]));

/** An unpaid bill is voided; a paid one waits for the cashier to refund it. */
const releaseInvoice = (t: Tx, appointment: number) =>
  t.q(`UPDATE invoices SET status = CASE WHEN paid > 0 THEN 'refund_due' ELSE 'void' END WHERE appointment_id=$1`, [appointment]);

export const cancelAppointment = (u: User, id: number) => tx(async (t) => {
  const [a] = await t.q('SELECT a.*, s.branch_id FROM appointments a JOIN slots s ON s.id=a.slot_id WHERE a.id=$1 FOR UPDATE OF a', [id]);
  if (!a || (u.role === 'patient' && a.patient_id !== u.patient_id)) throw new HttpError(404, 'Appointment not found');
  if (u.role !== 'patient') inBranch(u, a.branch_id);
  if (a.status !== 'booked') throw new HttpError(409, `A ${a.status.replace('_', ' ')} appointment cannot be cancelled`);
  await t.q(`UPDATE appointments SET status='cancelled' WHERE id=$1`, [id]);
  await t.q(`UPDATE slots SET status='open' WHERE id=$1 AND status='booked'`, [a.slot_id]);
  await releaseInvoice(t, id);
  await audit(t, u, a.branch_id, 'cancel', 'appointment', id);
  await notify(t, a.patient_id, 'Your appointment has been cancelled.');
  return { id, status: 'cancelled' };
});

export const checkIn = (u: User, id: number) => tx(async (t) => {
  const [a] = await t.q(`SELECT a.*, s.branch_id, s.doctor_id, ${SLOT_DAY}::text AS day, ${SLOT_DAY}=${TODAY} AS today FROM appointments a JOIN slots s ON s.id=a.slot_id WHERE a.id=$1 FOR UPDATE OF a`, [id]);
  if (!a) throw new HttpError(404, 'Appointment not found');
  inBranch(u, a.branch_id);
  if (!a.today) throw new HttpError(409, 'Check-in opens on the day of the appointment');
  if (a.status !== 'booked') throw new HttpError(409, `Appointment is already ${a.status.replace('_', ' ')}`);
  await t.q('SELECT id FROM doctors WHERE id=$1 FOR UPDATE', [a.doctor_id]); // serialises token numbers
  const [q] = await t.q(
    `INSERT INTO queue_tokens (appointment_id,doctor_id,branch_id,queue_date,token_no)
     SELECT $1,$2,$3,$4::date, coalesce(max(token_no),0)+1 FROM queue_tokens WHERE doctor_id=$2 AND queue_date=$4::date RETURNING id, token_no`, [id, a.doctor_id, a.branch_id, a.day]);
  await t.q(`UPDATE appointments SET status='checked_in' WHERE id=$1`, [id]);
  await audit(t, u, a.branch_id, 'check_in', 'appointment', id, q);
  await notify(t, a.patient_id, `You are checked in. Your token is A-${q.token_no}.`);
  return q;
});

export const getQueue = (u: User, doctorId: number) => {
  if (u.role === 'doctor' && u.doctor_id !== doctorId) throw new HttpError(403, 'You can only open your own queue');
  return tx((t) => t.q(
    `SELECT q.id, q.token_no, q.status, p.full_name AS patient, p.mrn, to_char(q.checked_in_at AT TIME ZONE 'Asia/Dhaka','HH12:MI AM') AS checked_in
       FROM queue_tokens q JOIN appointments a ON a.id=q.appointment_id JOIN patients p ON p.id=a.patient_id
      WHERE q.doctor_id=$1 AND q.queue_date=${TODAY} AND ($2::int IS NULL OR q.branch_id=$2) ORDER BY q.token_no`, [doctorId, u.branch_id]));
};

/** What a patient may see: numbers only, never other people's names. */
export const myQueue = (u: User) => tx((t) => t.q(
  `SELECT q.token_no, q.status, d.full_name AS doctor,
          (SELECT token_no FROM queue_tokens x WHERE x.doctor_id=q.doctor_id AND x.queue_date=q.queue_date AND x.status='serving') AS serving,
          (SELECT count(*)::int FROM queue_tokens x WHERE x.doctor_id=q.doctor_id AND x.queue_date=q.queue_date AND x.status IN ('waiting','serving') AND x.token_no < q.token_no) AS ahead,
          d.avg_minutes
     FROM queue_tokens q JOIN appointments a ON a.id=q.appointment_id JOIN doctors d ON d.id=q.doctor_id
    WHERE a.patient_id=$1 AND q.queue_date=${TODAY} ORDER BY q.id DESC`, [u.patient_id]));

export const callNext = (u: User, b: { doctorId: number; currentTokenId: number | null; mark: 'done' | 'skipped' }) => tx(async (t) => {
  if (u.role === 'doctor' && u.doctor_id !== b.doctorId) throw new HttpError(403, 'You can only run your own queue');
  await t.q('SELECT id FROM doctors WHERE id=$1 FOR UPDATE', [b.doctorId]);
  const rows = await t.q(`SELECT * FROM queue_tokens WHERE doctor_id=$1 AND queue_date=${TODAY} ORDER BY token_no`, [b.doctorId]);
  if (rows[0]) inBranch(u, rows[0].branch_id);
  const cur = rows.find((r) => r.status === 'serving');
  // The caller says who they saw being served. If a colleague already moved on, do nothing.
  if ((cur?.id ?? null) !== b.currentTokenId) throw new HttpError(409, 'A colleague already called the next patient. The list has been refreshed.');
  const next = rows.find((r) => r.status === 'waiting');
  if (!cur && !next) throw new HttpError(409, 'Nobody is waiting');
  if (cur) {
    await t.q('UPDATE queue_tokens SET status=$2 WHERE id=$1', [cur.id, b.mark]);
    await t.q('UPDATE appointments SET status=$2 WHERE id=$1', [cur.appointment_id, b.mark === 'done' ? 'completed' : 'no_show']);
  }
  if (next) {
    await t.q(`UPDATE queue_tokens SET status='serving', called_at=now() WHERE id=$1`, [next.id]);
    const [a] = await t.q('SELECT patient_id FROM appointments WHERE id=$1', [next.appointment_id]);
    await notify(t, a.patient_id, `Token A-${next.token_no}: please go in, the doctor is ready for you.`);
  }
  await audit(t, u, rows[0].branch_id, 'call_next', 'queue', next?.id ?? null, { finished: cur?.token_no, mark: b.mark });
  return { serving: next?.token_no ?? null };
});

export const cancelDay = (u: User, b: { doctorId: number; date: string; reason: string }) => tx(async (t) => {
  if (u.role === 'doctor' && u.doctor_id !== b.doctorId) throw new HttpError(403, 'You can only change your own schedule');
  const [{ past }] = await t.q(`SELECT $1::date < ${TODAY} AS past`, [b.date]);
  if (past) throw new HttpError(400, 'That day has already passed');
  await ensureSlots(t, b.date);
  const slots = await t.q(`SELECT s.id, s.branch_id FROM slots s WHERE s.doctor_id=$1 AND ${SLOT_DAY}=$2::date FOR UPDATE`, [b.doctorId, b.date]);
  if (!slots.length) throw new HttpError(404, 'The doctor has no sessions that day');
  inBranch(u, slots[0].branch_id);
  const [x] = await t.q('INSERT INTO schedule_exceptions (doctor_id,on_date,reason,created_by) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING id', [b.doctorId, b.date, b.reason, u.id]);
  if (!x) throw new HttpError(409, 'That day is already cancelled');
  const hit = await t.q(
    `UPDATE appointments a SET status='cancelled' FROM slots s WHERE s.id=a.slot_id AND s.doctor_id=$1 AND ${SLOT_DAY}=$2::date AND a.status='booked' RETURNING a.id, a.patient_id`, [b.doctorId, b.date]);
  await t.q(`UPDATE slots s SET status='blocked', held_by=NULL, held_until=NULL WHERE s.doctor_id=$1 AND ${SLOT_DAY}=$2::date`, [b.doctorId, b.date]);
  const [d] = await t.q('SELECT full_name FROM doctors WHERE id=$1', [b.doctorId]);
  for (const a of hit) {
    await releaseInvoice(t, a.id);
    await notify(t, a.patient_id, `${d.full_name} is unavailable on ${b.date}. Your appointment was cancelled; please pick a new time.`);
  }
  await audit(t, u, slots[0].branch_id, 'cancel_day', 'schedule', x.id, { date: b.date, patients: hit.length }, b.reason);
  return { notified: hit.length };
});

export const listLab = (u: User) => tx((t) => t.q(
  `SELECT l.id, l.barcode, l.status, l.version, x.name AS test, p.full_name AS patient, p.mrn, l.review_note, e.full_name AS entered_by,
          CASE WHEN $1::int IS NULL THEN l.result ELSE v.result END AS result, v.version_no,
          l.status <> 'published' AND l.due_at < now() AS late, to_char(v.published_at AT TIME ZONE 'Asia/Dhaka','DD Mon YYYY') AS published
     FROM lab_orders l JOIN tests x ON x.id=l.test_id JOIN patients p ON p.id=l.patient_id LEFT JOIN users e ON e.id=l.entered_by
     LEFT JOIN LATERAL (SELECT * FROM report_versions r WHERE r.lab_order_id=l.id ORDER BY version_no DESC LIMIT 1) v ON true
    WHERE ($1::int IS NULL OR l.patient_id=$1) AND ($2::int IS NULL OR l.branch_id=$2) ORDER BY l.id DESC LIMIT 100`, [u.role === 'patient' ? u.patient_id : null, u.branch_id]));

export const orderTest = (u: User, b: { patientId: number; testId: number }) => tx(async (t) => {
  const [x] = await t.q('SELECT * FROM tests WHERE id=$1', [b.testId]);
  if (!x) throw new HttpError(404, 'Test not found');
  const [br] = await t.q('SELECT id, code FROM branches WHERE id=$1', [u.branch_id]);
  const [inv] = await t.q('INSERT INTO invoices (patient_id,branch_id,description,total) VALUES ($1,$2,$3,$4) RETURNING id', [b.patientId, br.id, `Lab: ${x.name}`, x.price]);
  const [l] = await t.q(
    `INSERT INTO lab_orders (patient_id,branch_id,test_id,invoice_id,barcode,due_at) VALUES ($1,$2,$3,$4,$5,now() + $6::int * interval '1 hour') RETURNING id, barcode`,
    [b.patientId, br.id, x.id, inv.id, `${br.code}-${x.code}-${randomBytes(4).toString('hex').toUpperCase()}`, x.tat_hours]);
  await audit(t, u, br.id, 'order_test', 'lab_order', l.id, { test: x.code });
  return l;
});

const LAB_STEPS: Record<string, { from: string; to: string; role: string }> = {
  collect: { from: 'ordered', to: 'collected', role: 'lab_tech' },
  receive: { from: 'collected', to: 'received', role: 'lab_tech' },
  process: { from: 'received', to: 'processing', role: 'lab_tech' },
  enter: { from: 'processing', to: 'pending_approval', role: 'lab_tech' },
  approve: { from: 'pending_approval', to: 'published', role: 'pathologist' },
  return: { from: 'pending_approval', to: 'processing', role: 'pathologist' },
  amend: { from: 'published', to: 'processing', role: 'pathologist' },
};

export const moveLab = (u: User, id: number, b: { action: string; version: number; text?: string }) => tx(async (t) => {
  const step = LAB_STEPS[b.action];
  if (step.role !== u.role) throw new HttpError(403, `Only a ${step.role.replace('_', ' ')} can do this`);
  const [l] = await t.q('SELECT * FROM lab_orders WHERE id=$1 FOR UPDATE', [id]);
  if (!l) throw new HttpError(404, 'Sample not found');
  inBranch(u, l.branch_id);
  if (l.version !== b.version) throw new HttpError(409, 'Someone updated this sample first. Showing the latest version.');
  if (l.status !== step.from) throw new HttpError(409, `Cannot ${b.action} a sample that is ${l.status.replace('_', ' ')}`);
  if (['enter', 'return', 'amend'].includes(b.action) && !b.text) throw new HttpError(400, b.action === 'enter' ? 'Enter the result' : 'Give a reason');
  if (b.action === 'approve' && l.entered_by === u.id) throw new HttpError(403, 'A result must be approved by a different person');
  await t.q(
    `UPDATE lab_orders SET status=$2, version=version+1,
        result = CASE WHEN $3='enter' THEN $4 ELSE result END, entered_by = CASE WHEN $3='enter' THEN $5::int ELSE entered_by END,
        review_note = CASE WHEN $3 IN ('return','amend') THEN $4 WHEN $3='enter' THEN NULL ELSE review_note END,
        approved_by = CASE WHEN $3='approve' THEN $5::int END, published_at = CASE WHEN $3='approve' THEN now() END WHERE id=$1`, [id, step.to, b.action, b.text ?? null, u.id]);
  await audit(t, u, l.branch_id, b.action, 'lab_order', id, { from: l.status, to: step.to, previousResult: l.result }, ['return', 'amend'].includes(b.action) ? b.text! : null);
  if (b.action === 'amend') await notify(t, l.patient_id, `Report ${l.barcode} is being corrected. Please wait for the new version before relying on it.`);
  if (b.action === 'approve') {
    const [r] = await t.q(
      `INSERT INTO report_versions (lab_order_id,version_no,result,entered_by,approved_by)
       SELECT $1, coalesce(max(version_no),0)+1, $2, $3, $4 FROM report_versions WHERE lab_order_id=$1 RETURNING version_no`, [id, l.result, l.entered_by, u.id]);
    await notify(t, l.patient_id, r.version_no > 1 ? `A corrected version of report ${l.barcode} is ready.` : `Your report ${l.barcode} is ready. Open Reports to view it.`);
  }
  return { id, status: step.to, version: l.version + 1 };
});

export const listInvoices = (u: User) => tx((t) => t.q(
  `SELECT i.id, i.description, i.total, i.discount, i.paid, CASE WHEN i.status IN ('void','refund_due') THEN 0 ELSE i.due END AS due, i.status, p.full_name AS patient, p.mrn
     FROM invoices i JOIN patients p ON p.id=i.patient_id WHERE ($1::int IS NULL OR i.patient_id=$1) AND ($2::int IS NULL OR i.branch_id=$2) ORDER BY i.id DESC LIMIT 100`, [u.role === 'patient' ? u.patient_id : null, u.branch_id]));

const settle = (t: Tx, id: number, paid: number, discount: number, status: string) =>
  t.q(`UPDATE invoices SET paid=$2::numeric, discount=$3::numeric,
        status = CASE WHEN $4='refund_due' THEN CASE WHEN $2::numeric=0 THEN 'void' ELSE 'refund_due' END
                      WHEN total - $3::numeric - $2::numeric = 0 THEN 'paid' WHEN $2::numeric = 0 THEN 'open' ELSE 'partially_paid' END
       WHERE id=$1 RETURNING id, total, discount, paid, due, status`, [id, paid.toFixed(2), discount.toFixed(2), status]);

export const pay = (u: User, id: number, b: { kind: 'payment' | 'refund'; amount: number; method: string; reason?: string; idempotencyKey: string }) => tx(async (t) => {
  const [i] = await t.q('SELECT * FROM invoices WHERE id=$1 FOR UPDATE', [id]);
  if (!i) throw new HttpError(404, 'Invoice not found');
  inBranch(u, i.branch_id);
  const [dup] = await t.q('SELECT invoice_id FROM payments WHERE idempotency_key=$1', [b.idempotencyKey]);
  if (dup) {
    if (dup.invoice_id !== id) throw new HttpError(409, 'Idempotency key was used for another invoice');
    return i;
  }
  if (b.kind === 'payment' && (['void', 'refund_due'].includes(i.status) || b.amount > Number(i.due))) throw new HttpError(409, 'Payment is more than the amount due');
  if (b.kind === 'refund' && b.amount > Number(i.paid)) throw new HttpError(409, 'Refund is more than the amount paid');
  if (b.kind === 'refund' && !b.reason) throw new HttpError(400, 'A refund needs a reason');
  const signed = b.kind === 'refund' ? -b.amount : b.amount;
  await t.q('INSERT INTO payments (invoice_id,kind,amount,method,reason,idempotency_key,received_by) VALUES ($1,$2,$3,$4,$5,$6,$7)', [id, b.kind, signed.toFixed(2), b.method, b.reason ?? null, b.idempotencyKey, u.id]);
  const [out] = await settle(t, id, Number(i.paid) + signed, Number(i.discount), i.status);
  await audit(t, u, i.branch_id, b.kind, 'invoice', id, { amount: signed, method: b.method }, b.reason ?? null);
  return out;
});

export const discount = (u: User, id: number, b: { amount: number; reason: string }) => tx(async (t) => {
  const [i] = await t.q('SELECT * FROM invoices WHERE id=$1 FOR UPDATE', [id]);
  if (!i) throw new HttpError(404, 'Invoice not found');
  if (['void', 'refund_due'].includes(i.status)) throw new HttpError(409, 'This invoice is closed');
  if (b.amount > Number(i.total) - Number(i.paid)) throw new HttpError(409, 'Discount is more than the unpaid amount');
  const [out] = await settle(t, id, Number(i.paid), b.amount, i.status);
  await audit(t, u, i.branch_id, 'discount', 'invoice', id, { from: i.discount, to: b.amount }, b.reason);
  return out;
});

export const myNotifications = (u: User) => tx((t) => t.q(
  `SELECT id::int, message, to_char(created_at AT TIME ZONE 'Asia/Dhaka','DD Mon, HH12:MI AM') AS time FROM notifications WHERE patient_id=$1 ORDER BY id DESC LIMIT 20`, [u.patient_id]));

export const overview = () => tx((t) => t.q(
  `SELECT b.name,
     (SELECT count(*)::int FROM queue_tokens q WHERE q.branch_id=b.id AND q.queue_date=${TODAY} AND q.status='done') AS seen,
     (SELECT count(*)::int FROM queue_tokens q WHERE q.branch_id=b.id AND q.queue_date=${TODAY} AND q.status='waiting') AS waiting,
     (SELECT count(*)::int FROM lab_orders l WHERE l.branch_id=b.id AND l.status<>'published') AS open_tests,
     (SELECT count(*)::int FROM lab_orders l WHERE l.branch_id=b.id AND l.status<>'published' AND l.due_at<now()) AS late_tests,
     (SELECT coalesce(sum(y.amount),0) FROM payments y JOIN invoices i ON i.id=y.invoice_id WHERE i.branch_id=b.id AND (y.created_at AT TIME ZONE 'Asia/Dhaka')::date=${TODAY}) AS collected,
     (SELECT coalesce(sum(i.due),0) FROM invoices i WHERE i.branch_id=b.id AND i.status IN ('open','partially_paid')) AS outstanding
   FROM branches b ORDER BY b.id`));

export const auditTrail = () => tx((t) => t.q(
  `SELECT a.id::int, u.full_name AS actor, u.role, a.action, a.entity, a.entity_id, a.detail, a.reason, b.name AS branch, to_char(a.created_at AT TIME ZONE 'Asia/Dhaka','DD Mon, HH12:MI AM') AS time
     FROM audit_logs a JOIN users u ON u.id=a.actor_id LEFT JOIN branches b ON b.id=a.branch_id ORDER BY a.id DESC LIMIT 60`));

/** One published report for printing. Every opening is logged. */
export const getReport = (u: User, id: number) => tx(async (t) => {
  const [r] = await t.q(
    `SELECT l.id, l.barcode, l.patient_id, l.branch_id, l.status <> 'published' AS under_correction, x.name AS test, p.full_name AS patient, p.mrn, b.name AS branch,
            v.version_no, v.result, e.full_name AS entered_by, a.full_name AS approved_by, to_char(v.published_at AT TIME ZONE 'Asia/Dhaka','DD Mon YYYY, HH12:MI AM') AS published
       FROM lab_orders l JOIN tests x ON x.id=l.test_id JOIN patients p ON p.id=l.patient_id JOIN branches b ON b.id=l.branch_id
       JOIN report_versions v ON v.lab_order_id=l.id JOIN users e ON e.id=v.entered_by JOIN users a ON a.id=v.approved_by
      WHERE l.id=$1 ORDER BY v.version_no DESC LIMIT 1`, [id]);
  if (!r || (u.role === 'patient' && r.patient_id !== u.patient_id)) throw new HttpError(404, 'Report not found');
  if (u.role !== 'patient') inBranch(u, r.branch_id);
  await audit(t, u, r.branch_id, 'view_report', 'lab_order', id, { version: r.version_no });
  return r;
});

export const finance = (b: { from: string; to: string }) => tx((t) => {
  if (b.from > b.to) throw new HttpError(400, 'The start date is after the end date');
  return t.q(
    `WITH pay AS (
       SELECT i.branch_id, sum(y.amount) FILTER (WHERE y.kind='payment') AS received, -sum(y.amount) FILTER (WHERE y.kind='refund') AS refunded, sum(y.amount) AS net,
              sum(y.amount) FILTER (WHERE y.method='cash') AS cash, sum(y.amount) FILTER (WHERE y.method='card') AS card, sum(y.amount) FILTER (WHERE y.method='mobile_banking') AS mobile
         FROM payments y JOIN invoices i ON i.id=y.invoice_id WHERE (y.created_at AT TIME ZONE 'Asia/Dhaka')::date BETWEEN $1::date AND $2::date GROUP BY 1),
     bill AS (
       SELECT branch_id, sum(total) AS billed, sum(discount) AS discounts, sum(due) AS due FROM invoices
        WHERE status IN ('open','partially_paid','paid') AND (created_at AT TIME ZONE 'Asia/Dhaka')::date BETWEEN $1::date AND $2::date GROUP BY 1)
     SELECT b.name, coalesce(billed,0) AS billed, coalesce(discounts,0) AS discounts, coalesce(due,0) AS due, coalesce(received,0) AS received,
            coalesce(refunded,0) AS refunded, coalesce(net,0) AS net, coalesce(cash,0) AS cash, coalesce(card,0) AS card, coalesce(mobile,0) AS mobile
       FROM branches b LEFT JOIN pay ON pay.branch_id=b.id LEFT JOIN bill ON bill.branch_id=b.id ORDER BY b.id`, [b.from, b.to]);
});

export const listStaff = () => tx(async (t) => ({
  branches: await t.q('SELECT id, name FROM branches ORDER BY id'),
  staff: await t.q(`SELECT u.id, u.full_name, u.email, u.role, u.active, b.name AS branch FROM users u LEFT JOIN branches b ON b.id=u.branch_id WHERE u.role <> 'patient' ORDER BY u.id`),
}));

/** The shared demo logins are public, so nobody may lock other visitors out of them. */
const isDemo = (email: string) => email.endsWith('@medibranch.test');

export const createStaff = (u: User, b: { name: string; email: string; password: string; role: string; branchId?: number }) => tx(async (t) => {
  if (b.role !== 'manager' && !b.branchId) throw new HttpError(400, 'Choose a branch for this role');
  const branch = b.role === 'manager' ? null : b.branchId!;
  const email = b.email.toLowerCase();
  if ((await t.q('SELECT 1 FROM users WHERE email=$1', [email])).length) throw new HttpError(409, 'That email already has an account');
  const [n] = await t.q('INSERT INTO users (email,password_hash,full_name,role,branch_id) VALUES ($1,$2,$3,$4,$5) RETURNING id', [email, hashPassword(b.password), b.name, b.role, branch]);
  await audit(t, u, branch, 'create_staff', 'user', n.id, { role: b.role });
  return n;
});

export const updateStaff = (u: User, id: number, b: { active?: boolean; password?: string; reason: string }) => tx(async (t) => {
  const [s] = await t.q(`SELECT * FROM users WHERE id=$1 AND role <> 'patient' FOR UPDATE`, [id]);
  if (!s) throw new HttpError(404, 'Staff account not found');
  if (id === u.id) throw new HttpError(409, 'You cannot change your own account here');
  if (isDemo(s.email)) throw new HttpError(403, 'Shared demo accounts cannot be changed');
  if (b.active === undefined && !b.password) throw new HttpError(400, 'Nothing to change');
  await t.q('UPDATE users SET active=$2, password_hash=$3, failed_logins=0, locked_until=NULL WHERE id=$1', [id, b.active ?? s.active, b.password ? hashPassword(b.password) : s.password_hash]);
  await t.q('DELETE FROM sessions WHERE user_id=$1', [id]);
  await audit(t, u, s.branch_id, b.password ? 'reset_password' : b.active ? 'enable_staff' : 'disable_staff', 'user', id, {}, b.reason);
  return { id };
});

/** Signs out every session, so a stolen one stops working too. */
export const changePassword = (u: User, b: { current: string; next: string }) => tx(async (t) => {
  const [me] = await t.q('SELECT * FROM users WHERE id=$1 FOR UPDATE', [u.id]);
  if (isDemo(me.email)) throw new HttpError(403, 'Shared demo accounts cannot be changed');
  if (!verifyPassword(b.current, me.password_hash)) throw new HttpError(400, 'Current password is incorrect');
  await t.q('UPDATE users SET password_hash=$2 WHERE id=$1', [u.id, hashPassword(b.next)]);
  await t.q('DELETE FROM sessions WHERE user_id=$1', [u.id]);
  await audit(t, u, u.branch_id, 'change_password', 'user', u.id);
  return { ok: true };
});
