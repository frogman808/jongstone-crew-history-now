// HTTP 오류 — 라우트 핸들러가 던지면 응답 가공 계층이 { error, code, requestId } 형태로 바꿔 보낸다
export class HttpError extends Error {
  status: number;
  code: string;
  details?: unknown;
  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'HttpError';
    this.status = status; this.code = code; this.details = details;
  }
}

export const badRequest = (message: string, details?: unknown) => new HttpError(400, 'bad_request', message, details);
export const unauthorized = (message = '로그인이 필요합니다') => new HttpError(401, 'unauthorized', message);
export const forbidden = (message = '권한이 없습니다') => new HttpError(403, 'forbidden', message);
export const notFound = (message = '찾을 수 없습니다') => new HttpError(404, 'not_found', message);
export const conflict = (message: string) => new HttpError(409, 'conflict', message);
export const payloadTooLarge = (message: string) => new HttpError(413, 'payload_too_large', message);
export const tooManyRequests = (retryAfterSec: number) => new HttpError(429, 'rate_limited', `요청이 너무 많습니다. ${retryAfterSec}초 뒤에 다시 시도하세요`, { retryAfterSec });
export const unavailable = (message: string, details?: unknown) => new HttpError(503, 'unavailable', message, details);

// 기존 파이프라인 코드가 던지는 { status } 달린 일반 Error도 같은 형태로 다룬다
export function toHttpError(e: any): HttpError {
  if (e instanceof HttpError) return e;
  if (e && typeof e.status === 'number') return new HttpError(e.status, 'error', e.message || '오류');
  return new HttpError(500, 'internal', e?.message || '서버 오류');
}
