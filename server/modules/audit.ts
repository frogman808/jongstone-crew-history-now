// 요청 컨텍스트에서 감사 로그를 남기는 도우미
import { auditLog } from '../db/audit.ts';
import type { RequestContext } from '../core/http.ts';

export function audit(ctx: RequestContext, action: string, target?: { type: string; id: string | number }, detail?: unknown) {
  try {
    auditLog.add({ userId: ctx.user?.id || null, userEmail: ctx.user?.email ?? null, action, targetType: target?.type, targetId: target?.id, ip: ctx.ip, requestId: ctx.requestId, detail });
  } catch (e: any) { ctx.log.error('감사 로그 기록 실패', { action, err: e.message }); }
}
