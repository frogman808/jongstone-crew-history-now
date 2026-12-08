// HTTP 서버 본체 — 요청 하나가 지나가는 순서:
//   요청 ID → 보안 헤더 → CORS/Origin 검사 → 속도 제한 → 인증(세션) → 라우트 매칭 → 권한(로그인/관리자/소유자)
//   → 본문 읽기(크기 제한) → 스키마 검증 → 핸들러 → JSON 응답  /  오류는 한 곳에서 같은 형태로 변환
// createApp()은 서버를 띄우지 않고 만들기만 하므로 테스트에서 임의 포트로 띄울 수 있다.
import http from 'node:http';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { DATA, ROOT } from './config.ts';
import { settings as baseSettings, type Settings } from './settings.ts';
import { logger } from './core/logger.ts';
import { HttpError, badRequest, forbidden, notFound, payloadTooLarge, toHttpError, tooManyRequests, unauthorized } from './core/errors.ts';
import { send, type RequestContext, type Route } from './core/http.ts';
import { Router } from './core/router.ts';
import { createRateLimiter } from './core/rateLimit.ts';
import { gauge, inc, observe } from './core/metrics.ts';
import { parseOrThrow } from './core/validate.ts';
import { buildOpenApi, docsHtml } from './core/openapi.ts';
import { sendFile, serveDist } from './core/static.ts';
import { one } from './db.ts';
import { sessions } from './db/users.ts';
import { runs } from './pipeline/orchestrator.ts';
import { LOCAL_USER, tokenFromRequest } from './modules/auth/auth.service.ts';
import { authRoutes } from './modules/auth/auth.routes.ts';
import { authorizeResource, assertProjectAccess } from './modules/access.ts';
import { projectRoutes } from './modules/projects/projects.routes.ts';
import { assetRoutes, clipRoutes, sceneRoutes } from './modules/projects/studio.routes.ts';
import { timelineRoutes } from './modules/projects/timeline.routes.ts';
import { VERSION, systemRoutes } from './modules/system/system.routes.ts';
import { adminRoutes } from './modules/admin/admin.routes.ts';

export interface AppOptions { settings?: Partial<Settings> }
export interface App {
  server: http.Server;
  router: Router;
  settings: Settings;
  fallback: ((req: http.IncomingMessage, res: http.ServerResponse, next: () => void) => void) | null;
  listen(port?: number, host?: string): Promise<number>;
  close(graceMs?: number): Promise<void>;
}

const NO_BODY = new Set(['GET', 'HEAD', 'OPTIONS']);
const UNLIMITED = new Set(['/api/healthz', '/api/readyz', '/api/metrics', '/api/openapi.json', '/api/docs']);

function readBody(req: http.IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const len = Number(req.headers['content-length'] || 0);
    if (len > limit) return reject(payloadTooLarge(`요청이 너무 큽니다 (최대 ${Math.round(limit / 1024)}KB)`));
    const chunks: Buffer[] = []; let n = 0;
    req.on('data', (c: Buffer) => { n += c.length; if (n > limit) reject(payloadTooLarge(`요청이 너무 큽니다 (최대 ${Math.round(limit / 1024)}KB)`)); else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

export function createApp(opts: AppOptions = {}): App {
  const settings: Settings = { ...baseSettings, ...opts.settings, rateLimit: { ...baseSettings.rateLimit, ...opts.settings?.rateLimit } };
  const router = new Router();
  let spec: ReturnType<typeof buildOpenApi> | null = null;
  const getSpec = () => spec ||= buildOpenApi(router.list(), VERSION);
  router.add(...authRoutes, ...projectRoutes, ...assetRoutes, ...sceneRoutes, ...clipRoutes, ...timelineRoutes, ...adminRoutes,
    ...systemRoutes(() => router.list(), getSpec, () => docsHtml(getSpec())));

  const authLimiter = createRateLimiter(settings.rateLimit.authPerMin);
  const apiLimiter = createRateLimiter(settings.rateLimit.apiPerMin);
  gauge('hvs_users_total', () => one<{ n: number }>('SELECT COUNT(*) n FROM users')!.n);
  gauge('hvs_projects_total', () => one<{ n: number }>('SELECT COUNT(*) n FROM projects')!.n);
  gauge('hvs_sessions_active', () => sessions.activeCount());
  gauge('hvs_pipelines_running', () => runs.size);

  const app: App = { server: null as any, router, settings, fallback: null, listen: null as any, close: null as any };

  const clientIp = (req: http.IncomingMessage) => {
    if (settings.trustProxy) { const xf = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim(); if (xf) return xf; }
    return req.socket.remoteAddress || 'unknown';
  };

  const authenticate = (ctx: RequestContext) => {
    if (!settings.authRequired) { ctx.user = LOCAL_USER; return; }
    const token = tokenFromRequest(ctx.req.headers as any);
    const s = token ? sessions.find(token) : undefined;
    if (s) { ctx.user = s.user; ctx.sessionId = s.sessionId; }
  };

  // 브라우저가 다른 사이트에서 보낸 변경 요청을 막는다 (SameSite 쿠키에 더한 2차 방어)
  function checkOrigin(req: http.IncomingMessage) {
    const origin = req.headers.origin;
    if (!origin || NO_BODY.has(req.method || 'GET')) return;
    let host = ''; try { host = new URL(origin).host; } catch { throw forbidden('잘못된 Origin입니다'); }
    if (host !== req.headers.host && !settings.corsOrigins.includes(origin)) throw forbidden('허용되지 않은 Origin입니다');
  }

  function securityHeaders(res: http.ServerResponse) {
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('x-frame-options', 'DENY');
    res.setHeader('referrer-policy', 'same-origin');
    if (settings.isProd) res.setHeader('content-security-policy', "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'");
  }

  function cors(req: http.IncomingMessage, res: http.ServerResponse): boolean {
    const origin = req.headers.origin;
    if (origin && settings.corsOrigins.includes(origin)) {
      res.setHeader('access-control-allow-origin', origin); res.setHeader('access-control-allow-credentials', 'true'); res.setHeader('vary', 'Origin');
      if (req.method === 'OPTIONS') {
        res.writeHead(204, { 'access-control-allow-methods': 'GET,POST,PUT,PATCH,DELETE', 'access-control-allow-headers': 'content-type,authorization', 'access-control-max-age': '600' }); res.end(); return true;
      }
    }
    return false;
  }

  function sendError(ctx: RequestContext, e: unknown) {
    const he = toHttpError(e);
    const hide = he.status >= 500 && settings.isProd;
    if (he.status >= 500) ctx.log.error('요청 처리 실패', { err: he.message, stack: (e as Error)?.stack?.split('\n').slice(0, 4).join(' | ') });
    if (ctx.res.headersSent) { ctx.res.end(); return; }
    const headers: Record<string, string> = {};
    if (he.status === 429) headers['retry-after'] = String((he.details as any)?.retryAfterSec ?? 1);
    send(ctx.res, he.status, { error: hide ? '서버 오류가 발생했습니다' : he.message, code: he.code, requestId: ctx.requestId, ...(he.details && !hide ? { details: he.details } : {}) }, headers);
  }

  async function handleApi(ctx: RequestContext) {
    const limiter = ctx.path === '/api/auth/login' || ctx.path === '/api/auth/signup' ? authLimiter : UNLIMITED.has(ctx.path) ? null : apiLimiter;
    if (limiter) { const r = limiter.hit(ctx.ip); ctx.res.setHeader('x-ratelimit-remaining', String(r.remaining)); if (!r.ok) throw tooManyRequests(r.retryAfterSec); }
    authenticate(ctx);

    const m = router.match(ctx.method, ctx.path);
    if (!m) throw notFound(`없는 API입니다: ${ctx.method} ${ctx.path}`);
    if ('allow' in m) { ctx.res.setHeader('allow', m.allow.join(', ')); throw new HttpError(405, 'method_not_allowed', '허용되지 않는 메서드입니다'); }
    const { route, params } = m;
    ctx.route = route; ctx.params = params;

    if (route.auth !== 'public' && !ctx.user) throw unauthorized();
    if (route.auth === 'admin' && ctx.user!.role !== 'admin') throw forbidden('관리자만 사용할 수 있습니다');
    if (route.resource) authorizeResource(ctx.user, settings.authRequired, route.resource, Number(params.id));

    if (!NO_BODY.has(ctx.method)) {
      const type = String(ctx.req.headers['content-type'] || '');
      if (route.multipart) {
        if (!type.startsWith('multipart/form-data')) throw badRequest('multipart/form-data로 보내야 합니다');
        const cap = settings.maxUploadMb * 1024 * 1024 * 10;
        if (Number(ctx.req.headers['content-length'] || 0) > cap) throw payloadTooLarge('업로드가 너무 큽니다');
        ctx.form = await new Request('http://local/', { method: 'POST', headers: ctx.req.headers as any, body: Readable.toWeb(ctx.req) as any, duplex: 'half' } as any).formData();
      } else {
        const raw = await readBody(ctx.req, settings.maxJsonKb * 1024);
        if (raw.length) { try { ctx.body = JSON.parse(raw.toString('utf8')); } catch { throw badRequest('JSON 형식이 올바르지 않습니다'); } }
      }
    }
    if (route.body) ctx.body = parseOrThrow(route.body, ctx.body);

    const result = await route.handler(ctx);
    if (ctx.handled) return;
    send(ctx.res, ctx.status, result ?? { ok: true });
  }

  async function handleMedia(ctx: RequestContext) {
    authenticate(ctx);
    if (settings.authRequired) {
      if (!ctx.user) throw unauthorized();
      const m = /^\/media\/(?:assets|tts|video|exports|vision|render)\/(\d+)\//.exec(ctx.path);
      if (m) assertProjectAccess(ctx.user, true, Number(m[1])); else if (ctx.user.role !== 'admin') throw forbidden();
    }
    const file = path.resolve(DATA, ctx.path.slice(7));
    const fs = await import('node:fs');
    if (!file.startsWith(DATA + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) throw notFound('파일이 없습니다');
    ctx.handled = true;
    sendFile(ctx.req, ctx.res, file, { download: ctx.query.get('download') || undefined, cache: 'private, no-cache' });
  }

  const server = http.createServer(async (req, res) => {
    const t0 = process.hrtime.bigint();
    const hdrId = String(req.headers['x-request-id'] || '');
    const requestId = /^[\w-]{8,64}$/.test(hdrId) ? hdrId : randomUUID();
    res.setHeader('x-request-id', requestId);
    securityHeaders(res);

    let url: URL, pathname: string;
    try { url = new URL(req.url || '/', 'http://x'); pathname = decodeURIComponent(url.pathname); } catch { return send(res, 400, { error: '잘못된 주소입니다', code: 'bad_request', requestId }); }
    const ctx: RequestContext = {
      req, res, method: req.method || 'GET', path: pathname, query: url.searchParams, params: {}, body: undefined, ip: clientIp(req), requestId,
      log: logger.child({ requestId }), settings, user: null, sessionId: null, status: 200, handled: false,
      setCookie(v) { const prev = res.getHeader('set-cookie'); res.setHeader('set-cookie', prev ? [...(Array.isArray(prev) ? prev : [String(prev)]), v] : [v]); },
      sendText(body, contentType, status = 200) { ctx.handled = true; res.writeHead(status, { 'content-type': contentType, 'content-length': Buffer.byteLength(body), 'cache-control': 'no-store' }); res.end(body); },
    };
    const kind = pathname.startsWith('/api/') ? 'api' : pathname.startsWith('/media/') ? 'media' : 'static';

    res.on('finish', () => {
      const secs = Number(process.hrtime.bigint() - t0) / 1e9;
      const route = ctx.route ? ctx.route.path : kind === 'api' ? 'unmatched' : `/${kind}`;
      inc('http_requests_total', { method: ctx.method, route, status: String(res.statusCode) });
      observe('http_request_duration_seconds', { method: ctx.method, route }, secs);
      const noisy = kind !== 'api' || UNLIMITED.has(pathname);
      ctx.log[noisy ? 'debug' : res.statusCode >= 500 ? 'error' : 'info']('request', { method: ctx.method, path: pathname, status: res.statusCode, ms: +(secs * 1000).toFixed(1), ip: ctx.ip, user: ctx.user?.id || undefined });
    });

    try {
      if (cors(req, res)) return;
      checkOrigin(req);
      if (kind === 'api') return await handleApi(ctx);
      if (kind === 'media') return await handleMedia(ctx);
      if (app.fallback) return app.fallback(req, res, () => send(res, 404, { error: 'not found', code: 'not_found', requestId }));
      if (!serveDist(req, res, path.join(ROOT, 'web', 'dist'), pathname)) send(res, 404, { error: 'web/dist 없음 — npm run build 먼저', code: 'not_found', requestId });
    } catch (e) { sendError(ctx, e); }
  });
  app.server = server;

  app.listen = (port = settings.port, host = '0.0.0.0') => new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolve((server.address() as any).port));
  });
  app.close = (graceMs = 5000) => new Promise<void>(resolve => {
    server.close(() => resolve());
    server.closeIdleConnections();
    setTimeout(() => server.closeAllConnections(), graceMs).unref();   // SSE처럼 열려 있는 연결은 유예 후 끊는다
  });
  return app;
}

export type { Route };
