// 진행 상황 구독 — 서버가 SSE(/api/projects/:id/stream)로 "바뀌었다"고 알릴 때만 다시 불러온다.
// SSE가 막힌 환경(일부 프록시)에서는 자동으로 기존 폴링으로 돌아간다.
import { useEffect, useRef } from 'react';
import { DEMO } from '../demo/mock';

export function useProjectStream(id: number, reload: () => void, isActive: () => boolean) {
  const reloadRef = useRef(reload); reloadRef.current = reload;
  const activeRef = useRef(isActive); activeRef.current = isActive;
  useEffect(() => {
    let es: EventSource | null = null, poll = 0, dead = false, failures = 0;
    const startPolling = () => {
      const tick = () => { if (dead) return; poll = window.setTimeout(() => { reloadRef.current(); tick(); }, activeRef.current() ? 1500 : 8000); };
      tick();
    };
    if (DEMO || typeof EventSource === 'undefined') startPolling();   // 데모에는 서버 스트림이 없다
    else {
      es = new EventSource(`/api/projects/${id}/stream`);
      es.addEventListener('change', () => reloadRef.current());
      es.addEventListener('ready', () => { failures = 0; });
      es.onerror = () => { if (++failures >= 3 && !poll) { es?.close(); startPolling(); } };   // 3번 연속 끊기면 폴링으로
    }
    const safety = window.setInterval(() => reloadRef.current(), 30_000);                  // 스트림이 조용해도 30초마다 한 번은 맞춰 본다
    return () => { dead = true; es?.close(); clearTimeout(poll); clearInterval(safety); };
  }, [id]);
}
