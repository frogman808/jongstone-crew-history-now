// 인증 서비스 — 가입·로그인·세션. 컨트롤러(라우트)는 HTTP만, 규칙은 여기서 처리한다.
import { users, sessions, type User } from '../../db/users.ts';
import { conflict, forbidden, unauthorized, badRequest } from '../../core/errors.ts';
import { hashPassword, verifyPassword, passwordProblem } from './password.ts';
import type { Settings } from '../../settings.ts';

export const COOKIE = 'hvs_sid';
export const LOCAL_USER: User = { id: 0, email: 'local@dev', name: '로컬 개발', role: 'admin', disabled: 0, created_at: '', last_login_at: null };

export const publicUser = (u: User) => ({ id: u.id, email: u.email, name: u.name, role: u.role, createdAt: u.created_at, lastLoginAt: u.last_login_at });

export function cookieHeader(token: string, s: Settings, clear = false) {
  const parts = [`${COOKIE}=${clear ? '' : token}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', clear ? 'Max-Age=0' : `Max-Age=${s.sessionTtlDays * 86400}`];
  if (s.cookieSecure) parts.push('Secure');
  return parts.join('; ');
}

export function tokenFromRequest(headers: { cookie?: string; authorization?: string }): string | null {
  const bearer = /^Bearer\s+(\S+)$/i.exec(headers.authorization || '')?.[1];
  if (bearer) return bearer;
  const c = (headers.cookie || '').split(';').map(x => x.trim()).find(x => x.startsWith(COOKIE + '='));
  return c ? decodeURIComponent(c.slice(COOKIE.length + 1)) : null;
}

export async function signup(s: Settings, input: { email: string; password: string; name: string }, ip: string, ua: string | null) {
  const first = users.count() === 0;
  if (!first && !s.allowSignup) throw forbidden('가입이 닫혀 있습니다. 관리자에게 문의하세요');
  const problem = passwordProblem(input.password); if (problem) throw badRequest(problem);
  if (users.byEmail(input.email)) throw conflict('이미 가입된 이메일입니다');
  const id = users.create(input.email, input.name || input.email.split('@')[0], await hashPassword(input.password), first ? 'admin' : 'user');
  const adopted = first ? users.adoptOrphanProjects(id) : 0;   // 로그인 도입 전 프로젝트는 첫 관리자에게
  users.touchLogin(id);
  return { user: users.byId(id)!, token: sessions.create(id, ip, ua), first, adopted };
}

// 관리자가 만드는 계정 — 가입이 닫혀 있어도 만들 수 있고, 세션은 만들지 않는다 (본인이 로그인해서 쓴다)
export async function createUserByAdmin(input: { email: string; password: string; name?: string; role?: 'admin' | 'user' }) {
  const problem = passwordProblem(input.password); if (problem) throw badRequest(problem);
  if (users.byEmail(input.email)) throw conflict('이미 가입된 이메일입니다');
  const id = users.create(input.email, input.name || input.email.split('@')[0], await hashPassword(input.password), input.role || 'user');
  return users.byId(id)!;
}

// 존재하지 않는 이메일에도 같은 시간이 걸리도록 더미 해시와 비교한다 (계정 존재 여부 추측 방지)
const DUMMY = 'scrypt$16384$8$1$AAAAAAAAAAAAAAAAAAAAAA==$' + Buffer.alloc(64).toString('base64');
export async function login(input: { email: string; password: string }, ip: string, ua: string | null) {
  const row = users.byEmail(input.email);
  const ok = await verifyPassword(input.password, row?.password_hash ?? DUMMY);
  if (!row || !ok) throw unauthorized('이메일 또는 비밀번호가 올바르지 않습니다');
  if (row.disabled) throw forbidden('비활성화된 계정입니다');
  users.touchLogin(row.id);
  return { user: users.byId(row.id)!, token: sessions.create(row.id, ip, ua) };
}

export async function changePassword(userId: number, current: string, next: string, keepSessionId: string | null) {
  const row = users.byEmail(users.byId(userId)!.email)!;
  if (!(await verifyPassword(current, row.password_hash))) throw unauthorized('현재 비밀번호가 올바르지 않습니다');
  const problem = passwordProblem(next); if (problem) throw badRequest(problem);
  users.setPassword(userId, await hashPassword(next));
  return sessions.removeAllOf(userId, keepSessionId ?? undefined);   // 다른 기기의 로그인은 끊는다
}
