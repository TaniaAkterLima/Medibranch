'use client';
import { useState } from 'react';
import { api, taka, today, useLive } from './api';
import { Problem, Table, useAction } from './ui';

const ROLES = ['receptionist', 'lab_tech', 'pathologist', 'cashier', 'manager'];

export function Finance() {
  const [r, set] = useState({ from: today().slice(0, 8) + '01', to: today() });
  const f = useLive(`/finance?from=${r.from}&to=${r.to}`, 15000);
  const sum = (k: string) => f.data.reduce((n: number, b: any) => n + Number(b[k]), 0);
  const cols = ['billed', 'discounts', 'due', 'received', 'refunded', 'net', 'cash', 'card', 'mobile'];
  return <section className="card"><h2>Financial report</h2>
    <div className="row"><label>From<input type="date" value={r.from} max={r.to} onChange={(e) => e.target.value && set({ ...r, from: e.target.value })} /></label><label>To<input type="date" value={r.to} min={r.from} onChange={(e) => e.target.value && set({ ...r, to: e.target.value })} /></label></div>
    <p className="muted">Billed, discounts and due come from invoices created in this period. The rest is money received or refunded in this period.</p>
    <Problem text={f.error} />
    <Table head={['Branch', 'Billed', 'Discounts', 'Still due', 'Received', 'Refunded', 'Net', 'Cash', 'Card', 'Mobile']} empty="No branches." rows={f.data ? [...f.data.map((b: any) => [b.name, ...cols.map((c) => taka(b[c]))]), [<b>All branches</b>, ...cols.map((c) => <b>{taka(sum(c))}</b>)]] : null} /></section>;
}

export function Staff() {
  const list = useLive('/staff', 15000);
  const blank = { name: '', email: '', password: '', role: 'receptionist', branchId: 1 };
  const [f, set] = useState(blank);
  const [edit, setEdit] = useState<{ id: number; name: string; kind: 'disable' | 'enable' | 'reset' } | null>(null);
  const [e2, setE2] = useState({ password: '', reason: '' });
  const { busy, run } = useAction(list.reload);
  const create = (e: React.FormEvent) => { e.preventDefault(); run(async () => { const { branchId, ...rest } = f; await api('/staff', f.role === 'manager' ? rest : { ...rest, branchId }); set(blank); }, 'Account created'); };
  const save = (e: React.FormEvent) => { e.preventDefault(); run(async () => { await api(`/staff/${edit!.id}`, edit!.kind === 'reset' ? e2 : { active: edit!.kind === 'enable', reason: e2.reason }); setEdit(null); }, 'Account updated'); };
  const start = (s: any, kind: 'disable' | 'enable' | 'reset') => { setEdit({ id: s.id, name: s.full_name, kind }); setE2({ password: '', reason: '' }); };
  return <><section className="card"><h2>Add a staff account</h2><form className="row" onSubmit={create}>
      <label>Full name<input required minLength={2} value={f.name} onChange={(e) => set({ ...f, name: e.target.value })} /></label>
      <label>Work email<input type="email" required value={f.email} onChange={(e) => set({ ...f, email: e.target.value })} /></label>
      <label>Temporary password<input type="password" autoComplete="new-password" required minLength={8} value={f.password} onChange={(e) => set({ ...f, password: e.target.value })} /></label>
      <label>Role<select value={f.role} onChange={(e) => set({ ...f, role: e.target.value })}>{ROLES.map((r) => <option key={r} value={r}>{r.replace('_', ' ')}</option>)}</select></label>
      {f.role !== 'manager' && <label>Branch<select value={f.branchId} onChange={(e) => set({ ...f, branchId: +e.target.value })}>{(list.data?.branches ?? []).map((b: any) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></label>}
      <button className="primary" disabled={busy}>Create account</button></form></section>
    <section className="card"><h2>Staff</h2><Problem text={list.error} />
      {edit && <form className="hold" onSubmit={save}><b>{edit.kind === 'reset' ? 'Reset password' : edit.kind === 'enable' ? 'Enable' : 'Disable'}: {edit.name}</b>
        {edit.kind === 'reset' && <label>New password<input type="password" autoComplete="new-password" required minLength={8} value={e2.password} onChange={(e) => setE2({ ...e2, password: e.target.value })} /></label>}
        <label>Reason<input required minLength={3} value={e2.reason} onChange={(e) => setE2({ ...e2, reason: e.target.value })} /></label><button className="primary" disabled={busy}>Save</button><button type="button" onClick={() => setEdit(null)}>Close</button></form>}
      <Table head={['Name', 'Email', 'Role', 'Branch', 'Status', '']} empty="No staff yet." rows={list.data?.staff.map((s: any) => [s.full_name, s.email, s.role.replace('_', ' '), s.branch ?? 'All', <span className={`chip ${s.active ? 'green' : 'red'}`}>{s.active ? 'active' : 'disabled'}</span>,
        s.email.endsWith('@medibranch.test') ? <span className="muted">Shared demo</span> : <span className="row"><button onClick={() => start(s, s.active ? 'disable' : 'enable')}>{s.active ? 'Disable' : 'Enable'}</button><button onClick={() => start(s, 'reset')}>Reset password</button></span>]) ?? null} /></section></>;
}

export function Account({ onDone }: { onDone: () => void }) {
  const [f, set] = useState({ current: '', next: '' });
  const { busy, run } = useAction();
  return <section className="card"><h2>Change password</h2><p className="muted">You will be signed out on every device.</p>
    <form className="row" onSubmit={(e) => { e.preventDefault(); run(async () => { await api('/account/password', f); onDone(); }, 'Password changed. Please sign in again.'); }}>
      <label>Current password<input type="password" autoComplete="current-password" required value={f.current} onChange={(e) => set({ ...f, current: e.target.value })} /></label>
      <label>New password<input type="password" autoComplete="new-password" required minLength={8} value={f.next} onChange={(e) => set({ ...f, next: e.target.value })} /></label>
      <button className="primary" disabled={busy}>Change password</button></form></section>;
}
