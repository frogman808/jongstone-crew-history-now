// 감사 로그 — 누가 언제 무엇을 했는지(로그인·프로젝트 생성/삭제·내보내기 등)를 남긴다
import { all, one, run } from '../db.ts';

export interface AuditRow { id: number; ts: string; user_id: number | null; user_email: string | null; action: string; target_type: string | null; target_id: string | null; ip: string | null; request_id: string | null; detail: string | null }

export const auditLog = {
  add(e: { userId?: number | null; userEmail?: string | null; action: string; targetType?: string; targetId?: string | number; ip?: string | null; requestId?: string; detail?: unknown }) {
    run('INSERT INTO audit_log (user_id, user_email, action, target_type, target_id, ip, request_id, detail) VALUES (?,?,?,?,?,?,?,?)',
      e.userId ?? null, e.userEmail ?? null, e.action, e.targetType ?? null, e.targetId != null ? String(e.targetId) : null, e.ip ?? null, e.requestId ?? null,
      e.detail === undefined ? null : JSON.stringify(e.detail).slice(0, 2000));
  },
  list(o: { limit?: number; offset?: number; action?: string; userId?: number } = {}) {
    const where: string[] = [], args: any[] = [];
    if (o.action) { where.push('action LIKE ?'); args.push(`${o.action}%`); }
    if (o.userId) { where.push('user_id=?'); args.push(o.userId); }
    const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = one<{ n: number }>(`SELECT COUNT(*) n FROM audit_log ${w}`, ...args)!.n;
    const items = all<AuditRow>(`SELECT * FROM audit_log ${w} ORDER BY id DESC LIMIT ? OFFSET ?`, ...args, Math.min(o.limit ?? 50, 200), o.offset ?? 0);
    return { items, total };
  },
};
