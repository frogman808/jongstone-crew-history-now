// /api/admin — 사용자 관리·감사 로그·운영 통계 (관리자 전용)
import type { Route } from '../../core/http.ts';
import { S } from '../../core/validate.ts';
import { badRequest, notFound } from '../../core/errors.ts';
import { all, one, q } from '../../db.ts';
import { users, sessions } from '../../db/users.ts';
import { auditLog } from '../../db/audit.ts';
import { renderJobsDb } from '../../db/jobs.ts';
import { runs } from '../../pipeline/orchestrator.ts';
import { storage } from '../../storage/index.ts';
import { audit } from '../audit.ts';
import { createUserByAdmin, publicUser } from '../auth/auth.service.ts';
import { email, password } from '../auth/auth.routes.ts';

export const adminRoutes: Route[] = [
  {
    method: 'GET', path: '/api/admin/users', tag: '관리자', auth: 'admin', summary: '사용자 목록',
    handler: () => {
      // 사용자별 사용량 — Claude 비용(프로젝트 소유자 기준), 영상 생성 초, TTS 글자 수
      const usage = new Map<number, { claudeUsd: number; videoSec: number; ttsChars: number }>();
      const get = (id: number) => { let u = usage.get(id); if (!u) usage.set(id, u = { claudeUsd: 0, videoSec: 0, ttsChars: 0 }); return u; };
      for (const r of all<{ uid: number; v: number }>('SELECT p.user_id uid, COALESCE(SUM(a.cost_usd),0) v FROM ai_usage a JOIN projects p ON p.id=a.project_id WHERE p.user_id IS NOT NULL GROUP BY p.user_id')) get(r.uid).claudeUsd = +r.v.toFixed(3);
      for (const r of all<{ uid: number; v: number }>('SELECT p.user_id uid, COALESCE(SUM(a.seconds),0) v FROM video_usage a JOIN projects p ON p.id=a.project_id WHERE p.user_id IS NOT NULL GROUP BY p.user_id')) get(r.uid).videoSec = r.v;
      for (const r of all<{ uid: number; v: number }>('SELECT p.user_id uid, COALESCE(SUM(a.chars),0) v FROM tts_usage a JOIN projects p ON p.id=a.project_id WHERE p.user_id IS NOT NULL GROUP BY p.user_id')) get(r.uid).ttsChars = r.v;
      return users.list().map(u => ({ ...publicUser(u), disabled: !!u.disabled, projects: u.projects, usage: usage.get(u.id) || { claudeUsd: 0, videoSec: 0, ttsChars: 0 } }));
    },
  },
  {
    method: 'POST', path: '/api/admin/users', tag: '관리자', auth: 'admin', summary: '계정 만들기 (가입이 닫혀 있어도 관리자가 만들 수 있다)',
    body: S.obj({ email, password, name: S.str({ max: 40, optional: true }), role: S.str({ enum: ['admin', 'user'], optional: true }) }),
    async handler(ctx) {
      const u = await createUserByAdmin(ctx.body);
      audit(ctx, 'admin.user_create', { type: 'user', id: u.id }, { role: u.role });
      ctx.status = 201;
      return { ...publicUser(u), disabled: false, projects: 0, usage: { claudeUsd: 0, videoSec: 0, ttsChars: 0 } };
    },
  },
  {
    method: 'PATCH', path: '/api/admin/users/:id', tag: '관리자', auth: 'admin', summary: '사용자 권한 변경·비활성화 (본인·마지막 관리자는 불가)',
    body: S.obj({ role: S.str({ enum: ['admin', 'user'], optional: true }), disabled: S.bool({ optional: true }) }),
    handler(ctx) {
      const target = users.byId(+ctx.params.id); if (!target) throw notFound('사용자를 찾을 수 없습니다');
      const { role, disabled } = ctx.body;
      if (target.id === ctx.user!.id) throw badRequest('자기 자신의 권한은 바꿀 수 없습니다');
      const losesAdmin = target.role === 'admin' && !target.disabled && (role === 'user' || disabled === true);
      if (losesAdmin && users.adminCount() <= 1) throw badRequest('마지막 관리자는 내릴 수 없습니다');
      if (role) users.setRole(target.id, role);
      if (disabled !== undefined) { users.setDisabled(target.id, disabled); if (disabled) sessions.removeAllOf(target.id); }
      audit(ctx, 'admin.user_update', { type: 'user', id: target.id }, ctx.body);
      return { ...publicUser(users.byId(target.id)!), disabled: !!users.byId(target.id)!.disabled };
    },
  },
  {
    method: 'GET', path: '/api/admin/audit', tag: '관리자', auth: 'admin', summary: '감사 로그 (action 접두어·userId·limit·offset)',
    handler(ctx) {
      const n = (k: string) => { const v = parseInt(ctx.query.get(k) || '', 10); return Number.isFinite(v) ? v : undefined; };
      return auditLog.list({ limit: n('limit'), offset: n('offset'), action: ctx.query.get('action') || undefined, userId: n('userId') });
    },
  },
  {
    method: 'GET', path: '/api/admin/stats', tag: '관리자', auth: 'admin', summary: '운영 통계 (사용자·프로젝트·실행 중 작업·저장 용량·API 사용량)',
    handler: () => ({
      users: users.count(), activeSessions: sessions.activeCount(),
      projects: one<{ n: number }>('SELECT COUNT(*) n FROM projects')!.n,
      projectsByStatus: Object.fromEntries(all<{ status: string; n: number }>('SELECT status, COUNT(*) n FROM projects GROUP BY status').map(r => [r.status, r.n])),
      runningPipelines: runs.size, runningRenders: renderJobsDb.runningCount(),
      diskBytes: storage.diskUsage(),
      usage: { claudeUsd: +q.aiSpent().spent.toFixed(4), claudeCalls: q.aiSpent().calls, ttsChars: one<{ v: number }>('SELECT COALESCE(SUM(chars),0) v FROM tts_usage')!.v, videoSec: one<{ v: number }>('SELECT COALESCE(SUM(seconds),0) v FROM video_usage')!.v },
    }),
  },
];
