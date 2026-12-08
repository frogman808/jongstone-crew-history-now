import { useEffect, useState } from 'react';
import { api } from '../api';

// API 잔여 크레딧 — Claude(적립 비용 기준), ElevenLabs(문자), Runway(크레딧)
export function CreditBar() {
  const [c, setC] = useState<any>(null);
  const load = (force = false) => api('GET', force ? '/api/credits' : '/api/health').then(setC).catch(() => {});
  useEffect(() => { load(); const t = setInterval(() => load(), 60_000); return () => clearInterval(t); }, []);
  if (!c) return <div className="credits muted">크레딧 확인 중…</div>;
  const chip = (label: string, value: string, warn = false, title?: string) => (
    <span className={`chip ${warn ? 'chip-warn' : ''}`} title={title}><b>{label}</b> {value}</span>
  );
  return (
    <div className="credits" onClick={() => load(true)} title="클릭하면 새로고침">
      {c.keys?.anthropic
        ? chip('Claude', c.claude?.remaining != null ? `$${c.claude.remaining} 남음` : `$${c.claude?.spent ?? 0} 사용`, c.claude?.remaining != null && c.claude.remaining < 2, `${c.claude?.model} · ${c.claude?.calls}회 호출`)
        : chip('Claude', '키 없음', true)}
      {c.keys?.elevenlabs
        ? chip('ElevenLabs', c.elevenlabs?.error ? '오류' : `${(c.elevenlabs?.remaining ?? 0).toLocaleString()}자`, (c.elevenlabs?.remaining ?? 0) < 5000, c.elevenlabs?.error || c.elevenlabs?.tier)
        : chip('ElevenLabs', '키 없음', true)}
      {c.keys?.runway
        ? chip('Runway', c.runway?.error ? '오류' : `${(c.runway?.credits ?? 0).toLocaleString()} cr`, (c.runway?.credits ?? 0) < 300, c.runway?.error || `오늘 ${c.runway?.usedToday ?? 0}/${c.runway?.daily ?? '-'}회`)
        : chip('Runway', '키 없음', true)}
    </div>
  );
}
