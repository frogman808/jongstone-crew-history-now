// 사용자·세션 저장소 — SQL은 이 파일에만 둔다
import { createHash, randomBytes } from 'node:crypto';
import { all, one, run } from '../db.ts';
import { settings } from '../settings.ts';

export interface User { id: number; email: string; name: string; role: 'admin' | 'user'; disabled: number; created_at: string; last_login_at: string | null }
export interface UserRow extends User { password_hash: string }
export interface SessionRow { id: string; user_id: number; created_at: string; last_seen_at: string; expires_at: string; ip: string | null; user_agent: string | null }

const PUBLIC = 'id, email, name, role, disabled, created_at, last_login_at';

export const users = {
  count: () => one<{ n: number }>('SELECT COUNT(*) n FROM users')!.n,
  byId: (id: number) => one<User>(`SELECT ${PUBLIC} FROM users WHERE id=?`, id),
  byEmail: (email: string) => one<UserRow>('SELECT * FROM users WHERE email=?', email),
  list: () => all<User & { projects: number }>(`SELECT ${PUBLIC.split(', ').map(c => 'u.' + c).join(', ')}, (SELECT COUNT(*) FROM projects p WHERE p.user_id=u.id) AS projects FROM users u ORDER BY u.id`),
  create(email: string, name: string, passwordHash: string, role: 'admin' | 'user') {
    const r = run('INSERT INTO users (email, name, password_hash, role) VALUES (?,?,?,?)', email, name, passwordHash, role);
    return Number(r.lastInsertRowid);
  },
  setPassword: (id: number, hash: string) => run('UPDATE users SET password_hash=? WHERE id=?', hash, id),
  setRole: (id: number, role: 'admin' | 'user') => run('UPDATE users SET role=? WHERE id=?', role, id),
  setDisabled: (id: number, disabled: boolean) => run('UPDATE users SET disabled=? WHERE id=?', disabled ? 1 : 0, id),
  touchLogin: (id: number) => run("UPDATE users SET last_login_at=datetime('now') WHERE id=?", id),
  adminCount: () => one<{ n: number }>("SELECT COUNT(*) n FROM users WHERE role='admin' AND disabled=0")!.n,
  // 로그인 기능이 생기기 전에 만든 프로젝트는 첫 관리자가 넘겨받는다
  adoptOrphanProjects: (userId: number) => Number(run('UPDATE projects SET user_id=? WHERE user_id IS NULL', userId).changes),
};

const sha = (t: string) => createHash('sha256').update(t).digest('hex');
const expiryIso = (days = settings.sessionTtlDays) => new Date(Date.now() + days * 86_400_000).toISOString().replace('T', ' ').slice(0, 19);

export const sessions = {
  create(userId: number, ip: string | null, userAgent: string | null) {
    const token = randomBytes(32).toString('base64url');
    run('INSERT INTO sessions (id, user_id, expires_at, ip, user_agent) VALUES (?,?,?,?,?)', sha(token), userId, expiryIso(), ip, userAgent?.slice(0, 200) ?? null);
    return token;
  },
  // 유효한 세션이면 사용자와 함께 돌려주고 사용 시각을 갱신한다 (만료가 가까우면 연장)
  find(token: string) {
    const row = one<SessionRow & UserRow>(
      `SELECT s.id AS sid, s.user_id, s.expires_at, s.last_seen_at, u.id, u.email, u.name, u.role, u.disabled, u.created_at, u.last_login_at
       FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.id=? AND s.expires_at > datetime('now')`, sha(token)) as any;
    if (!row || row.disabled) return undefined;
    const user: User = { id: row.id, email: row.email, name: row.name, role: row.role, disabled: row.disabled, created_at: row.created_at, last_login_at: row.last_login_at };
    run("UPDATE sessions SET last_seen_at=datetime('now'), expires_at=? WHERE id=?", expiryIso(), row.sid);
    return { user, sessionId: row.sid as string };
  },
  remove: (token: string) => run('DELETE FROM sessions WHERE id=?', sha(token)),
  removeById: (id: string, userId: number) => run('DELETE FROM sessions WHERE id=? AND user_id=?', id, userId),
  removeAllOf: (userId: number, exceptId?: string) => Number(run('DELETE FROM sessions WHERE user_id=? AND id<>?', userId, exceptId ?? '').changes),
  listOf: (userId: number) => all<Pick<SessionRow, 'id' | 'created_at' | 'last_seen_at' | 'expires_at' | 'ip' | 'user_agent'>>(
    'SELECT id, created_at, last_seen_at, expires_at, ip, user_agent FROM sessions WHERE user_id=? AND expires_at > datetime(\'now\') ORDER BY last_seen_at DESC', userId),
  purgeExpired: () => Number(run("DELETE FROM sessions WHERE expires_at <= datetime('now')").changes),
  activeCount: () => one<{ n: number }>("SELECT COUNT(*) n FROM sessions WHERE expires_at > datetime('now')")!.n,
};
