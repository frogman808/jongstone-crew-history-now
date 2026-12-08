// HTTP 계층 공통 타입 — 요청 컨텍스트와 라우트 정의
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Logger } from './logger.ts';
import type { Schema } from './validate.ts';
import type { Settings } from '../settings.ts';
import type { User } from '../db/users.ts';

export type AuthLevel = 'public' | 'user' | 'admin';
export type ResourceKind = 'project' | 'scene' | 'clip' | 'asset';

export interface RequestContext {
  req: IncomingMessage;
  res: ServerResponse;
  method: string;
  path: string;
  query: URLSearchParams;
  params: Record<string, string>;
  route?: Route;
  body: any;
  form?: FormData;
  ip: string;
  requestId: string;
  log: Logger;
  settings: Settings;
  user: User | null;
  sessionId: string | null;
  status: number;                         // 핸들러가 바꿀 수 있는 성공 응답 코드 (기본 200)
  handled: boolean;                       // 핸들러가 직접 응답(SSE·텍스트)했으면 true
  setCookie(value: string): void;
  sendText(body: string, contentType: string, status?: number): void;
}

export type Handler = (ctx: RequestContext) => Promise<unknown> | unknown;

export interface Route {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  path: string;                           // 예: /api/projects/:id
  summary: string;
  tag: string;
  auth: AuthLevel;
  body?: Schema;                          // 있으면 요청 본문을 검증한다
  resource?: ResourceKind;                // 있으면 :id가 가리키는 프로젝트의 소유자만 접근
  multipart?: boolean;                    // 파일 업로드 라우트
  handler: Handler;
}

export function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string | string[]> = {}) {
  if (res.headersSent) return;
  const data = body === undefined ? '' : JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(data), ...headers });
  res.end(data);
}
