'use client';
import { createContext, useContext, useState } from 'react';

export const Toast = createContext<(message: string, bad?: boolean) => void>(() => {});

/** Runs an action once at a time and reports the outcome. */
export function useAction(reload?: () => void) {
  const toast = useContext(Toast);
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<unknown>, done?: string) => {
    if (busy) return;
    setBusy(true);
    try { await fn(); if (done) toast(done); } catch (e: any) { toast(e.message, true); } finally { setBusy(false); reload?.(); }
  };
  return { busy, run };
}

const TONE: Record<string, string> = { serving: 'blue', done: 'green', completed: 'green', published: 'green', paid: 'green', cancelled: 'red', skipped: 'red', no_show: 'red', void: 'red', refund_due: 'amber', partially_paid: 'amber', pending_approval: 'amber' };
export const Chip = ({ s }: { s: string }) => <span className={`chip ${TONE[s] ?? ''}`}>{s.replaceAll('_', ' ')}</span>;

export function Table({ head, rows, empty }: { head: string[]; rows: React.ReactNode[][] | null; empty: string }) {
  if (!rows) return <p className="muted">Loading…</p>;
  if (!rows.length) return <p className="muted">{empty}</p>;
  return <div className="scroll"><table><thead><tr>{head.map((h, i) => <th key={i}>{h}</th>)}</tr></thead><tbody>{rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j}>{c}</td>)}</tr>)}</tbody></table></div>;
}
export const Problem = ({ text }: { text: string }) => (text ? <p className="problem" role="alert">{text}</p> : null);
