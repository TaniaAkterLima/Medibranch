'use client';
import { useCallback, useEffect, useState } from 'react';
import { api } from '@/components/api';
import { Account, Finance, Staff } from '@/components/admin';
import { PatientHome } from '@/components/booking';
import { Audit, Billing, Lab, Overview, Queue, Reception, Schedule } from '@/components/staff';
import { Toast } from '@/components/ui';

const DEMO = ['patient', 'reception', 'doctor', 'lab', 'pathologist', 'cashier', 'manager', 'uttara'];
const TABS: Record<string, string[]> = {
  patient: ['Appointments', 'Reports', 'Bills'], receptionist: ['Front desk', 'Queue', 'Schedule'], doctor: ['Queue', 'Schedule'],
  lab_tech: ['Samples'], pathologist: ['Samples'], cashier: ['Bills'], manager: ['Overview', 'Finance', 'Queue', 'Schedule', 'Samples', 'Bills', 'Staff', 'Audit'],
};

function SignIn({ onDone }: { onDone: () => void }) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [f, set] = useState({ email: 'patient@medibranch.test', password: 'demo1234', name: '', phone: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setError('');
    try { await api(`/auth/${mode}`, mode === 'login' ? { email: f.email, password: f.password } : f); onDone(); } catch (x: any) { setError(x.message); } finally { setBusy(false); }
  };
  const field = (k: keyof typeof f, label: string, type = 'text') => <label>{label}<input type={type} required value={f[k]} onChange={(e) => set({ ...f, [k]: e.target.value })} /></label>;
  return <main className="signin"><div><h1>Medibranch</h1><p className="lead">Book a doctor, follow your place in the queue and read your reports, across every branch.</p><p className="muted">Demo with fictional data. <a href="/docs">API documentation</a></p></div>
    <form className="card" onSubmit={submit}><h2>{mode === 'login' ? 'Sign in' : 'Create a patient account'}</h2>
      {mode === 'register' && <>{field('name', 'Full name')}{field('phone', 'Phone (01…)', 'tel')}</>}{field('email', 'Email', 'email')}{field('password', 'Password', 'password')}
      {error && <p className="problem" role="alert">{error}</p>}<button className="primary" disabled={busy}>{busy ? 'Please wait…' : mode === 'login' ? 'Sign in' : 'Create account'}</button>
      <button type="button" className="link" onClick={() => { setMode(mode === 'login' ? 'register' : 'login'); setError(''); set({ email: '', password: '', name: '', phone: '' }); }}>{mode === 'login' ? 'New patient? Create an account' : 'Already registered? Sign in'}</button>
      {mode === 'login' && <><p className="muted">Demo accounts, password demo1234:</p><div className="row">{DEMO.map((d) => <button type="button" key={d} onClick={() => set({ ...f, email: `${d}@medibranch.test`, password: 'demo1234' })}>{d}</button>)}</div></>}
    </form></main>;
}

function Panel({ tab, user, onSignedOut }: { tab: string; user: any; onSignedOut: () => void }) {
  const own = user.role === 'doctor' ? user.doctor_id : undefined;
  switch (tab) {
    case 'Appointments': return <PatientHome />;
    case 'Front desk': return <Reception />;
    case 'Queue': return <Queue own={own} />;
    case 'Schedule': return <Schedule own={own} />;
    case 'Reports': case 'Samples': return <Lab role={user.role} />;
    case 'Bills': return <Billing role={user.role} />;
    case 'Overview': return <Overview />;
    case 'Finance': return <Finance />;
    case 'Staff': return <Staff />;
    case 'Account': return <Account onDone={onSignedOut} />;
    default: return <Audit />;
  }
}

export default function Home() {
  const [user, setUser] = useState<any>(undefined);
  const [tab, setTab] = useState('');
  const [error, setError] = useState('');
  const [toast, setToast] = useState<{ text: string; bad?: boolean } | null>(null);
  const load = useCallback(() => { setError(''); api('/me').then((u) => { setUser(u); if (u) setTab(TABS[u.role][0]); }, (e) => setError(e.message)); }, []);
  useEffect(load, [load]);
  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(null), 5000); return () => clearTimeout(t); }, [toast]);
  const show = useCallback((text: string, bad?: boolean) => setToast({ text, bad }), []);
  if (error) return <main><p className="problem" role="alert">{error}</p><button onClick={load}>Try again</button></main>;
  if (user === undefined) return <main><p className="muted">Loading…</p></main>;
  if (!user) return <SignIn onDone={load} />;
  return <Toast.Provider value={show}>
    <header><b>Medibranch</b><nav>{[...TABS[user.role], 'Account'].map((t) => <button key={t} aria-current={t === tab ? 'page' : undefined} onClick={() => setTab(t)}>{t}</button>)}</nav><span>{user.full_name}</span><button onClick={() => api('/auth/logout', {}).then(() => setUser(null), (e) => show(e.message, true))}>Sign out</button></header>
    <main><Panel key={tab} tab={tab} user={user} onSignedOut={() => setUser(null)} /></main>
    {toast && <div className={`toast ${toast.bad ? 'bad' : ''}`} role="status">{toast.text}</div>}
  </Toast.Provider>;
}
