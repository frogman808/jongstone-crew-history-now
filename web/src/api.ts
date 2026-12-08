import { DEMO, demoApi } from './demo/mock';

export class ApiError extends Error {
  status: number; code?: string; details?: any;
  constructor(status: number, message: string, code?: string, details?: any) { super(message); this.name = 'ApiError'; this.status = status; this.code = code; this.details = details; }
}

// 세션 쿠키(HttpOnly)가 같은 출처 요청에 자동으로 붙는다. 로그인이 풀리면 앱 전체에 알린다.
export async function api<T = any>(method: string, url: string, body?: unknown): Promise<T> {
  if (DEMO) return demoApi(method, url, body) as Promise<T>;
  const isForm = body instanceof FormData;
  const r = await fetch(url, {
    method, credentials: 'same-origin',
    headers: isForm || body === undefined ? undefined : { 'content-type': 'application/json' },
    body: isForm ? body : body === undefined ? undefined : JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    if (r.status === 401 && !url.startsWith('/api/auth/')) window.dispatchEvent(new Event('auth:expired'));
    throw new ApiError(r.status, j.error || `요청 실패 (${r.status})`, j.code, j.details);
  }
  return j as T;
}
export const fmtSec = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
export const fmtSec1 = (s: number) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`;
export const fmtBytes = (n: number) => n > 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n > 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`;
