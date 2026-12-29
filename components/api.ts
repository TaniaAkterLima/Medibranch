'use client';
import { useCallback, useEffect, useState } from 'react';

export async function api(path: string, body?: unknown) {
  const res = await fetch('/api' + path, body === undefined ? { cache: 'no-store' } : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({ error: 'The server did not respond properly' }));
  if (!res.ok) throw new Error(data.error);
  return data;
}

/** Loads data and keeps it fresh while the tab is visible, so nobody has to reload the page. */
export function useLive(path: string | null, every = 4000) {
  const [state, set] = useState<{ path: string | null; data: any; error: string }>({ path: null, data: null, error: '' });
  const [tick, bump] = useState(0);
  useEffect(() => {
    if (!path) return;
    let live = true;
    const load = () => {
      if (document.hidden) return;
      api(path).then((data) => live && set({ path, data, error: '' }), (e) => live && set((s) => ({ path, data: s.path === path ? s.data : null, error: e.message })));
    };
    load();
    const timer = setInterval(load, every);
    document.addEventListener('visibilitychange', load);
    return () => { live = false; clearInterval(timer); document.removeEventListener('visibilitychange', load); };
  }, [path, every, tick]);
  const reload = useCallback(() => bump((n) => n + 1), []);
  return { data: state.path === path ? state.data : null, error: state.path === path ? state.error : '', reload };
}

export const taka = (n: unknown) => '৳' + Number(n).toLocaleString('en-IN');
export const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dhaka' }).format(new Date());
