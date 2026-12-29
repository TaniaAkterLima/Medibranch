'use client';
import { useParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { api } from '@/components/api';

export default function Report() {
  const { id } = useParams<{ id: string }>();
  const [r, set] = useState<any>(null);
  const [error, setError] = useState('');
  useEffect(() => { api(`/lab/${id}`).then(set, (e) => setError(e.message)); }, [id]);
  if (error) return <main><p className="problem" role="alert">{error}</p><a href="/">Go to Medibranch</a></main>;
  if (!r) return <main><p className="muted">Loading…</p></main>;
  const rows = [['Patient', `${r.patient} (${r.mrn})`], ['Sample', r.barcode], ['Branch', r.branch], ['Report version', r.version_no], ['Published', r.published], ['Entered by', r.entered_by], ['Approved by', r.approved_by]];
  return <main className="report"><button className="primary no-print" onClick={() => window.print()}>Print or save as PDF</button>
    <article className="card"><p className="muted">Medibranch · {r.branch}</p><h1>{r.test}</h1>
      {r.under_correction && <p className="problem"><b>This version is being corrected. Wait for the new version before relying on it.</b></p>}
      <p className="result">{r.result}</p><table><tbody>{rows.map(([k, v]) => <tr key={k}><th scope="row">{k}</th><td>{v}</td></tr>)}</tbody></table><p className="muted">Fictional demo data. Not a medical document.</p></article></main>;
}
