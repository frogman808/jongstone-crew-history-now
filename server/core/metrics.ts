// 운영 지표 — Prometheus 텍스트 형식(/api/metrics). 요청 수·지연 분포·게이지.
const BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];

const counters = new Map<string, number>();
const hist = new Map<string, { buckets: number[]; sum: number; count: number }>();
const gauges = new Map<string, () => number>();

const esc = (v: string) => v.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
const labelStr = (l: Record<string, string>) => Object.keys(l).length ? '{' + Object.entries(l).map(([k, v]) => `${k}="${esc(v)}"`).join(',') + '}' : '';

export function inc(name: string, labels: Record<string, string> = {}, by = 1) {
  const k = name + labelStr(labels); counters.set(k, (counters.get(k) || 0) + by);
}
export function observe(name: string, labels: Record<string, string>, seconds: number) {
  const k = name + labelStr(labels);
  let h = hist.get(k); if (!h) { h = { buckets: BUCKETS.map(() => 0), sum: 0, count: 0 }; hist.set(k, h); }
  BUCKETS.forEach((b, i) => { if (seconds <= b) h!.buckets[i]++; });
  h.sum += seconds; h.count++;
}
export const gauge = (name: string, fn: () => number) => { gauges.set(name, fn); };

export function resetMetrics() { counters.clear(); hist.clear(); }

export function renderMetrics(): string {
  const lines: string[] = [];
  const mem = process.memoryUsage();
  lines.push('# TYPE process_uptime_seconds gauge', `process_uptime_seconds ${process.uptime().toFixed(0)}`);
  lines.push('# TYPE process_resident_memory_bytes gauge', `process_resident_memory_bytes ${mem.rss}`);
  lines.push('# TYPE nodejs_heap_used_bytes gauge', `nodejs_heap_used_bytes ${mem.heapUsed}`);
  for (const [n, fn] of gauges) { let v = 0; try { v = fn(); } catch { /* 지표 계산 실패는 0으로 */ } lines.push(`# TYPE ${n} gauge`, `${n} ${v}`); }
  const seen = new Set<string>();
  for (const [k, v] of counters) { const n = k.split('{')[0]; if (!seen.has(n)) { lines.push(`# TYPE ${n} counter`); seen.add(n); } lines.push(`${k} ${v}`); }
  const seenH = new Set<string>();
  for (const [k, h] of hist) {
    const n = k.split('{')[0], lab = k.slice(n.length).replace(/^\{|\}$/g, '');
    if (!seenH.has(n)) { lines.push(`# TYPE ${n} histogram`); seenH.add(n); }
    BUCKETS.forEach((b, i) => lines.push(`${n}_bucket{${lab ? lab + ',' : ''}le="${b}"} ${h.buckets[i]}`));
    lines.push(`${n}_bucket{${lab ? lab + ',' : ''}le="+Inf"} ${h.count}`, `${n}_sum${lab ? `{${lab}}` : ''} ${h.sum.toFixed(6)}`, `${n}_count${lab ? `{${lab}}` : ''} ${h.count}`);
  }
  return lines.join('\n') + '\n';
}
