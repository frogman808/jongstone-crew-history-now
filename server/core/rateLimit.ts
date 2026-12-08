// 고정 창 속도 제한 — 키(보통 IP)마다 1분에 몇 번까지 허용할지. 서버 한 대 기준 메모리 구현.
export interface RateLimiter { hit(key: string): { ok: boolean; retryAfterSec: number; remaining: number }; reset(): void }

export function createRateLimiter(max: number, windowMs = 60_000): RateLimiter {
  const buckets = new Map<string, { start: number; count: number }>();
  const timer = setInterval(() => { const now = Date.now(); for (const [k, b] of buckets) if (now - b.start >= windowMs) buckets.delete(k); }, windowMs);
  timer.unref();
  return {
    hit(key) {
      const now = Date.now();
      let b = buckets.get(key);
      if (!b || now - b.start >= windowMs) { b = { start: now, count: 0 }; buckets.set(key, b); }
      b.count++;
      return { ok: b.count <= max, retryAfterSec: Math.max(1, Math.ceil((b.start + windowMs - now) / 1000)), remaining: Math.max(0, max - b.count) };
    },
    reset: () => buckets.clear(),
  };
}
