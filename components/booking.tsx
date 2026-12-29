'use client';
import { useEffect, useRef, useState } from 'react';
import { api, taka, today, useLive } from './api';
import { Chip, Problem, Table, useAction } from './ui';

export function Booking({ patientId, onBooked }: { patientId?: number; onBooked?: () => void }) {
  const doctors = useLive('/doctors', 60000);
  const [doctor, setDoctor] = useState(1);
  const [date, setDate] = useState(today());
  const [picked, setPicked] = useState<{ id: number; time: string; key: string; until?: number } | null>(null);
  const [left, setLeft] = useState(300);
  const slots = useLive(`/slots?doctorId=${doctor}&date=${date}`);
  const { busy, run } = useAction(slots.reload);
  const staff = patientId !== undefined;
  useEffect(() => setPicked(null), [doctor, date]);
  useEffect(() => {
    if (!picked?.until) return;
    const tick = () => { const s = Math.round((picked.until! - Date.now()) / 1000); setLeft(s); if (s <= 0) setPicked(null); };
    tick();
    const t = setInterval(tick, 1000);
    return () => clearInterval(t);
  }, [picked]);
  const choose = (s: any) => run(async () => {
    const hold = staff ? null : await api(`/slots/${s.id}/hold`, {});
    setPicked({ id: s.id, time: s.time, key: crypto.randomUUID(), until: hold ? new Date(hold.held_until).getTime() : undefined });
  });
  const confirm = () => run(async () => {
    await api('/appointments', { slotId: picked!.id, idempotencyKey: picked!.key, ...(staff ? { patientId } : {}) });
    setPicked(null); onBooked?.();
  }, 'Appointment booked');
  const d = doctors.data?.find((x: any) => x.id === doctor);
  return <section className="card">
    <h2>Book an appointment</h2>
    <div className="row">
      <label>Doctor<select value={doctor} onChange={(e) => setDoctor(+e.target.value)}>{(doctors.data ?? []).map((x: any) => <option key={x.id} value={x.id}>{x.full_name}, {x.specialty}</option>)}</select></label>
      <label>Date<input type="date" value={date} min={today()} onChange={(e) => e.target.value && setDate(e.target.value)} /></label>
    </div>
    {d && <p className="muted">Fee {taka(d.fee)}{slots.data?.[0] && ` · ${slots.data[0].branch} branch`}</p>}
    <Problem text={slots.error} />
    {slots.data?.length === 0 && <p className="muted">No times left on this day. Try another date.</p>}
    <div className="slots">{(slots.data ?? []).map((s: any) => <button key={s.id} disabled={busy || !['open', 'mine'].includes(s.status)} className={picked?.id === s.id ? 'slot mine' : `slot ${s.status}`} title={s.status} onClick={() => choose(s)}>{s.time}</button>)}</div>
    {picked && <div className="hold"><span>{picked.time} selected.{picked.until && ` Held for you for ${Math.max(0, Math.floor(left / 60))}:${String(Math.max(0, left % 60)).padStart(2, '0')}`}</span><button className="primary" disabled={busy} onClick={confirm}>Confirm booking</button></div>}
  </section>;
}

export function PatientHome() {
  const queue = useLive('/queue/mine', 3000), appts = useLive('/appointments'), notes = useLive('/notifications');
  const { busy, run } = useAction(appts.reload);
  const seen = useRef<number | null>(null);
  const q = queue.data?.find((x: any) => ['waiting', 'serving'].includes(x.status));
  const newest = notes.data?.[0]?.id ?? 0;
  useEffect(() => { if (notes.data) seen.current = newest; }, [newest, notes.data]);
  return <>
    {q && <section className="token" aria-live="polite"><p>Your token · {q.doctor}</p><strong>A-{q.token_no}</strong>
      <div className="stats"><div><b>{q.serving ? `A-${q.serving}` : '–'}</b>Now serving</div><div><b>{q.status === 'serving' ? 'Go in' : q.ahead}</b>{q.status === 'serving' ? 'It is your turn' : 'Ahead of you'}</div><div><b>{q.status === 'serving' ? '0' : `~${q.ahead * q.avg_minutes}`} min</b>Expected wait</div></div></section>}
    <Booking onBooked={appts.reload} />
    <section className="card"><h2>My appointments</h2><Problem text={appts.error} />
      <Table head={['When', 'Doctor', 'Branch', 'Status', '']} empty="No appointments yet. Pick a time above." rows={appts.data?.map((a: any) => [a.time, a.doctor, a.branch, <Chip s={a.status} />, a.status === 'booked' && <button disabled={busy} onClick={() => run(() => api(`/appointments/${a.id}/cancel`, {}), 'Appointment cancelled')}>Cancel</button>]) ?? null} /></section>
    <section className="card"><h2>Messages</h2><Table head={['When', 'Message']} empty="Confirmations and alerts will appear here." rows={notes.data?.map((n: any) => [n.time, n.message]) ?? null} /></section>
  </>;
}
