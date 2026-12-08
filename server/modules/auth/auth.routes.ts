// /api/auth — 가입·로그인·로그아웃·내 정보·비밀번호 변경·로그인 기기 관리
import type { Route } from '../../core/http.ts';
import { S } from '../../core/validate.ts';
import { users, sessions } from '../../db/users.ts';
import { unauthorized, notFound } from '../../core/errors.ts';
import { audit } from '../audit.ts';
import { COOKIE, LOCAL_USER, changePassword, cookieHeader, login, publicUser, signup, tokenFromRequest } from './auth.service.ts';

export const email = S.str({ format: 'email', max: 120 });
export const password = S.str({ min: 1, max: 128, keepSpace: true });
const ua = (ctx: { req: { headers: Record<string, any> } }) => (ctx.req.headers['user-agent'] as string | undefined) ?? null;

export const authRoutes: Route[] = [
  {
    method: 'GET', path: '/api/auth/status', tag: '인증', auth: 'public', summary: '로그인 필요 여부·가입 가능 여부',
    handler: ctx => ({ authRequired: ctx.settings.authRequired, allowSignup: ctx.settings.allowSignup || users.count() === 0, firstUser: users.count() === 0 }),
  },
  {
    method: 'POST', path: '/api/auth/signup', tag: '인증', auth: 'public', summary: '회원 가입 (첫 가입자는 관리자)',
    body: S.obj({ email, password, name: S.str({ max: 40, optional: true }) }),
    async handler(ctx) {
      const r = await signup(ctx.settings, ctx.body, ctx.ip, ua(ctx));
      ctx.user = r.user;
      ctx.setCookie(cookieHeader(r.token, ctx.settings));
      audit(ctx, 'auth.signup', { type: 'user', id: r.user.id }, { role: r.user.role, adoptedProjects: r.adopted });
      ctx.status = 201;
      return { user: publicUser(r.user), token: r.token };
    },
  },
  {
    method: 'POST', path: '/api/auth/login', tag: '인증', auth: 'public', summary: '로그인 (세션 쿠키 발급)',
    body: S.obj({ email, password }),
    async handler(ctx) {
      try {
        const r = await login(ctx.body, ctx.ip, ua(ctx));
        ctx.user = r.user;
        ctx.setCookie(cookieHeader(r.token, ctx.settings));
        audit(ctx, 'auth.login', { type: 'user', id: r.user.id });
        return { user: publicUser(r.user), token: r.token };
      } catch (e) {
        audit(ctx, 'auth.login_failed', { type: 'user', id: ctx.body.email });
        throw e;
      }
    },
  },
  {
    method: 'POST', path: '/api/auth/logout', tag: '인증', auth: 'public', summary: '로그아웃 (세션 폐기)',
    handler(ctx) {
      const token = tokenFromRequest(ctx.req.headers);
      if (token) sessions.remove(token);
      if (ctx.user) audit(ctx, 'auth.logout', { type: 'user', id: ctx.user.id });
      ctx.setCookie(cookieHeader('', ctx.settings, true));
      return { ok: true };
    },
  },
  {
    method: 'GET', path: '/api/auth/me', tag: '인증', auth: 'public', summary: '내 정보',
    handler(ctx) {
      if (!ctx.settings.authRequired) return { authRequired: false, user: publicUser(LOCAL_USER) };
      if (!ctx.user) throw unauthorized();
      return { authRequired: true, user: publicUser(ctx.user) };
    },
  },
  {
    method: 'POST', path: '/api/auth/password', tag: '인증', auth: 'user', summary: '비밀번호 변경 (다른 기기 로그아웃)',
    body: S.obj({ current: password, next: password }),
    async handler(ctx) {
      const revoked = await changePassword(ctx.user!.id, ctx.body.current, ctx.body.next, ctx.sessionId);
      audit(ctx, 'auth.password_change', { type: 'user', id: ctx.user!.id }, { revokedSessions: revoked });
      return { ok: true, revokedSessions: revoked };
    },
  },
  {
    method: 'GET', path: '/api/auth/sessions', tag: '인증', auth: 'user', summary: '내 로그인 기기 목록',
    handler: ctx => sessions.listOf(ctx.user!.id).map(s => ({ ...s, current: s.id === ctx.sessionId })),
  },
  {
    method: 'DELETE', path: '/api/auth/sessions/:id', tag: '인증', auth: 'user', summary: '선택한 기기 로그아웃',
    handler(ctx) {
      const r = sessions.removeById(ctx.params.id, ctx.user!.id);
      if (!r.changes) throw notFound('세션을 찾을 수 없습니다');
      audit(ctx, 'auth.session_revoke', { type: 'user', id: ctx.user!.id });
      return { ok: true };
    },
  },
];
export { COOKIE };
