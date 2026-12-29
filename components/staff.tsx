'use client';
import { useState } from 'react';
import { api, taka, today, useLive } from './api';
import { Booking } from './booking';
import { Chip, Problem, Table, useAction } from './ui';

export function Queue({ own }: { own?: number }) {
  const doctors = useLive('/doctors', 60000);
  const [picked, setDoctor] = useState(1);
  const doctor = own ?? picked;
  const queue = useLive(`/queue?doctorId=${doctor}`, 3000);
  const { busy, run } = useAction(queue.reload);
  const current = queue.data?.find((q: any) => q.status === 'serving');
  const advance = (mark: string) => run(() => api('/queue/next', { doctorId: doctor, currentTokenId: current?.id ?? null, mark }));
  return <section className="card"><div className="row between"><h2>Today&apos;s queue <span className="live">Live</span></h2>
    {!own && <select aria-label="Doctor" value={doctor} onChange={(e) => setDoctor(+e.target.value)}>{(doctors.data ?? []).map((d: any) => <option key={d.id} value={d.id}>{d.full_name}</option>)}</select>}</div>
    <Problem text={queue.error} />
    <Table head={['Token', 'Patient', 'MRN', 'Checked in', 'Status']} empty="Nobody has checked in yet." rows={queue.data?.map((q: any) => [<b>A-{q.token_no}</b>, q.patient, q.mrn, q.checked_in, <Chip s={q.status} />]) ?? null} />
    <div className="row"><button className="primary" disabled={busy || !queue.data?.length} onClick={() => advance('done')}>{current ? 'Finish and call next' : 'Call next'}</button><button disabled={busy || !current} onClick={() => advance('skipped')}>Mark no-show</button></div>
  </section>;
}

export function Schedule({ own }: { own?: number }) {
  const doctors = useLive('/doctors', 60000);
  const [f, set] = useState({ doctorId: own ?? 1, date: today(), reason: '' });
  const { busy, run } = useAction();
  return <section className="card"><h2>Cancel a doctor&apos;s day</h2><p className="muted">Blocks every open slot, cancels bookings and messages each affected patient in one step. Patients already checked in stay in the queue.</p>
    <form className="row" onSubmit={(e) => { e.preventDefault(); if (window.confirm(`Cancel all bookings on ${f.date}?`)) run(() => api('/schedule/cancel-day', f), 'Day cancelled and patients notified'); }}>
      {!own && <label>Doctor<select value={f.doctorId} onChange={(e) => set({ ...f, doctorId: +e.target.value })}>{(doctors.data ?? []).map((d: any) => <option key={d.id} value={d.id}>{d.full_name}</option>)}</select></label>}
      <label>Date<input type="date" required min={today()} value={f.date} onChange={(e) => set({ ...f, date: e.target.value })} /></label>
      <label>Reason<input required minLength={3} value={f.reason} onChange={(e) => set({ ...f, reason: e.target.value })} /></label>
      <button className="danger" disabled={busy}>Cancel the day</button></form></section>;
}

export function Reception() {
  const [search, setSearch] = useState('');
  const [patient, setPatient] = useState<any>(null);
  const [test, setTest] = useState(1);
  const found = useLive(search.trim().length > 1 ? `/patients?search=${encodeURIComponent(search.trim())}` : null, 30000);
  const tests = useLive('/tests', 60000), appts = useLive('/appointments');
  const { busy, run } = useAction(appts.reload);
  return <>
    <section className="card"><h2>Find a patient</h2><p className="muted">One record works in every branch.</p>
      <label>MRN, phone or name<input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="MB-100002" /></label>
      {found.data && <Table head={['MRN', 'Name', 'Phone', '']} empty="No match. The patient can register from the sign-in page." rows={found.data.map((p: any) => [p.mrn, p.full_name, p.phone, <button onClick={() => { setPatient(p); setSearch(''); }}>Select</button>])} />}
      {patient && <div className="hold"><span><b>{patient.full_name}</b> · {patient.mrn}</span><select aria-label="Test" value={test} onChange={(e) => setTest(+e.target.value)}>{(tests.data ?? []).map((t: any) => <option key={t.id} value={t.id}>{t.name}, {taka(t.price)}</option>)}</select><button disabled={busy} onClick={() => run(() => api('/lab', { patientId: patient.id, testId: test }), 'Test ordered and billed')}>Order test</button><button onClick={() => setPatient(null)}>Clear</button></div>}
    </section>
    {patient && <Booking patientId={patient.id} onBooked={appts.reload} />}
    <section className="card"><h2>Appointments</h2><Problem text={appts.error} />
      <Table head={['When', 'Patient', 'Doctor', 'Status', '']} empty="No upcoming appointments." rows={appts.data?.map((a: any) => [a.time, `${a.patient} (${a.mrn})`, a.doctor, <Chip s={a.status} />, a.status === 'booked' && <span className="row"><button className="primary" disabled={busy || !a.today} title={a.today ? '' : 'Opens on the day'} onClick={() => run(() => api(`/appointments/${a.id}/check-in`, {}), 'Checked in')}>Check in</button><button disabled={busy} onClick={() => run(() => api(`/appointments/${a.id}/cancel`, {}), 'Cancelled')}>Cancel</button></span>]) ?? null} /></section>
  </>;
}

const NEXT: Record<string, [string, string]> = { ordered: ['collect', 'Mark collected'], collected: ['receive', 'Mark received'], received: ['process', 'Start processing'], processing: ['enter', 'Submit result'] };
export function Lab({ role }: { role: string }) {
  const lab = useLive('/lab');
  const [text, setText] = useState<Record<number, string>>({});
  const { busy, run } = useAction(lab.reload);
  const move = (l: any, action: string) => run(async () => { await api(`/lab/${l.id}`, { action, version: l.version, ...(text[l.id] ? { text: text[l.id] } : {}) }); setText((t) => ({ ...t, [l.id]: '' })); });
  const field = (l: any, label: string) => <input aria-label={label} placeholder={label} value={text[l.id] ?? ''} onChange={(e) => setText({ ...text, [l.id]: e.target.value })} />;
  const patient = role === 'patient';
  return <section className="card"><h2>{patient ? 'My reports' : 'Samples'}</h2><Problem text={lab.error} />
    <Table head={['Sample', patient ? 'Test' : 'Patient and test', 'Status', 'Result', '']} empty="Nothing here yet." rows={lab.data?.map((l: any) => [
      <code>{l.barcode}</code>, patient ? l.test : <>{l.patient}<br /><span className="muted">{l.test}</span></>, <><Chip s={l.status} /> {l.late && <span className="chip red">late</span>}</>,
      <>{patient && l.result && l.status !== 'published' && <div className="problem">Being corrected. Wait for the new version.</div>}{l.result ?? (patient ? 'You will get a message when it is ready' : '–')}{!patient && l.review_note && <div className="problem">Returned: {l.review_note}</div>}</>,
      <span className="row">
        {l.version_no && <a href={`/report/${l.id}`} target="_blank">Open report</a>}
        {role === 'pathologist' && l.status === 'published' && <>{field(l, 'Reason to correct')}<button disabled={busy} onClick={() => move(l, 'amend')}>Correct</button></>}
        {role === 'lab_tech' && NEXT[l.status] && <>{l.status === 'processing' && field(l, 'Result')}<button className="primary" disabled={busy} onClick={() => move(l, NEXT[l.status][0])}>{NEXT[l.status][1]}</button></>}
        {role === 'pathologist' && l.status === 'pending_approval' && <><button className="primary" disabled={busy} onClick={() => move(l, 'approve')}>Approve</button>{field(l, 'Reason to return')}<button disabled={busy} onClick={() => move(l, 'return')}>Return</button></>}
      </span>]) ?? null} /></section>;
}

export function Billing({ role }: { role: string }) {
  const inv = useLive('/invoices');
  const [open, setOpen] = useState<{ id: number; kind: string; key: string } | null>(null);
  const [f, set] = useState({ amount: '', method: 'cash', reason: '' });
  const { busy, run } = useAction(inv.reload);
  const start = (id: number, kind: string, amount: unknown) => { setOpen({ id, kind, key: crypto.randomUUID() }); set({ amount: String(Number(amount)), method: 'cash', reason: '' }); };
  const save = (e: React.FormEvent) => { e.preventDefault(); run(async () => {
    const amount = Number(f.amount);
    if (open!.kind === 'discount') await api(`/invoices/${open!.id}/discount`, { amount, reason: f.reason });
    else await api(`/invoices/${open!.id}/payments`, { kind: open!.kind, amount, method: f.method, idempotencyKey: open!.key, ...(f.reason ? { reason: f.reason } : {}) });
    setOpen(null);
  }, 'Saved'); };
  return <section className="card"><h2>{role === 'patient' ? 'My bills' : 'Invoices'}</h2><Problem text={inv.error} />
    {open && <form className="hold" onSubmit={save}><b>Invoice {open.id}: {open.kind}</b><label>Amount<input type="number" step="0.01" min="0.01" required value={f.amount} onChange={(e) => set({ ...f, amount: e.target.value })} /></label>
      {open.kind !== 'discount' && <label>Method<select value={f.method} onChange={(e) => set({ ...f, method: e.target.value })}><option value="cash">Cash</option><option value="card">Card</option><option value="mobile_banking">Mobile banking</option></select></label>}
      {open.kind !== 'payment' && <label>Reason<input required minLength={3} value={f.reason} onChange={(e) => set({ ...f, reason: e.target.value })} /></label>}
      <button className="primary" disabled={busy}>Save</button><button type="button" onClick={() => setOpen(null)}>Close</button></form>}
    <Table head={['No.', 'Patient', 'For', 'Total', 'Discount', 'Paid', 'Due', 'Status', '']} empty="No invoices yet." rows={inv.data?.map((i: any) => [i.id, i.patient, i.description, taka(i.total), taka(i.discount), taka(i.paid), <b>{taka(i.due)}</b>, <Chip s={i.status} />,
      <span className="row">{role === 'cashier' && Number(i.due) > 0 && <button className="primary" onClick={() => start(i.id, 'payment', i.due)}>Take payment</button>}{role === 'cashier' && Number(i.paid) > 0 && <button onClick={() => start(i.id, 'refund', i.paid)}>Refund</button>}{role === 'manager' && Number(i.due) > 0 && <button onClick={() => start(i.id, 'discount', i.discount)}>Discount</button>}</span>]) ?? null} /></section>;
}

export function Overview() {
  const o = useLive('/overview', 8000);
  return <section className="card"><h2>Branches today <span className="live">Live</span></h2><Problem text={o.error} /><Table head={['Branch', 'Patients seen', 'Waiting', 'Open tests', 'Late tests', 'Collected', 'Outstanding (all time)']} empty="No branches." rows={o.data?.map((b: any) => [<b>{b.name}</b>, b.seen, b.waiting, b.open_tests, b.late_tests, taka(b.collected), taka(b.outstanding)]) ?? null} /></section>;
}
export function Audit() {
  const a = useLive('/audit', 8000);
  return <section className="card"><h2>Audit log</h2><p className="muted">The database rejects edits and deletes on this table.</p><Problem text={a.error} /><Table head={['When', 'Who', 'Action', 'Record', 'Details', 'Reason']} empty="No changes recorded yet." rows={a.data?.map((x: any) => [x.time, `${x.actor} (${x.role.replace('_', ' ')})`, x.action.replaceAll('_', ' '), `${x.entity.replace('_', ' ')} ${x.entity_id ?? ''}`, <code>{JSON.stringify(x.detail)}</code>, x.reason ?? '']) ?? null} /></section>;
}
