import { useEffect, useState } from 'react';

type Kind = 'info' | 'success' | 'error';
interface Toast { id: number; message: string; kind: Kind }
let seq = 0;
const listeners = new Set<(t: Toast) => void>();

// alert() 대신 쓰는 알림 — 화면 아래에 잠깐 떴다 사라진다
export function notify(message: string, kind: Kind = 'info') { const t = { id: ++seq, message, kind }; listeners.forEach(l => l(t)); }
export const notifyError = (e: unknown) => notify(e instanceof Error ? e.message : String(e), 'error');

export function Toaster() {
  const [items, setItems] = useState<Toast[]>([]);
  useEffect(() => {
    const on = (t: Toast) => { setItems(x => [...x.slice(-3), t]); setTimeout(() => setItems(x => x.filter(i => i.id !== t.id)), t.kind === 'error' ? 6000 : 3200); };
    listeners.add(on); return () => { listeners.delete(on); };
  }, []);
  return <div className="toaster" role="status" aria-live="polite">{items.map(t => <div key={t.id} className={`toast toast-${t.kind}`} onClick={() => setItems(x => x.filter(i => i.id !== t.id))}>{t.message}</div>)}</div>;
}
