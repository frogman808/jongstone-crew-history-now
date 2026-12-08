// 프로젝트 서비스 — 목록(검색·필터·정렬·페이지), 생성·수정·삭제·복제
import fs from 'node:fs';
import path from 'node:path';
import { ASPECTS, DATA, GEN_MODES } from '../../config.ts';
import { all, one, q, insert, setProject, deleteProject, type Project } from '../../db.ts';
import { STYLES } from '../../pipeline/styles.ts';
import { mgSlugs, projectMgSlugs } from '../../pipeline/lemo/catalog.ts';
import { isRunning } from '../../pipeline/orchestrator.ts';
import { S, type Schema } from '../../core/validate.ts';
import { badRequest, conflict } from '../../core/errors.ts';
import { storage } from '../../storage/index.ts';
import type { User } from '../../db/users.ts';
import { mediaUrl } from './projectView.ts';

export const PROJECT_SCHEMA: Schema = S.obj({
  title: S.str({ max: 120, optional: true }),
  topic: S.str({ max: 200, optional: true }),
  source_text: S.str({ max: 200_000, optional: true, keepSpace: true }),
  style: S.str({ enum: Object.keys(STYLES), optional: true }),
  aspect: S.str({ enum: Object.keys(ASPECTS), optional: true }),
  target_sec: S.int({ min: 15, max: 1800, optional: true }),          // 길이는 최대 30분까지 — 길이 상한 없이 클립 수로 늘어난다
  audience: S.str({ enum: ['elementary', 'middle', 'general'], optional: true }),
  perspective: S.str({ enum: ['narrator', 'character'], optional: true }),
  voice_id: S.str({ max: 80, optional: true, nullable: true }),
  character_voice_id: S.str({ max: 80, optional: true, nullable: true }),
  gen_mode: S.str({ enum: GEN_MODES, optional: true }),
  mg_style: S.str({ enum: ['', ...mgSlugs()], optional: true, nullable: true }),   // 모션그래픽 스타일(Lemo-Opuscar), ''=사용 안 함
  mg_styles: S.str({ max: 800, optional: true, nullable: true }),   // 여러 스타일(쉼표 구분) — 씬마다 어울리는 것을 배정. 첫 번째가 mg_style
  notes: S.str({ max: 8000, optional: true, keepSpace: true }),
  ask_assets: S.int({ min: 0, max: 1, optional: true }),
});

export const guardIdle = (pid: number) => { if (isRunning(pid)) throw conflict('파이프라인 실행 중에는 바꿀 수 없습니다. 중지 후 다시 시도하세요.'); };

export interface ListQuery { q: string; status: string; sort: 'newest' | 'oldest' | 'title'; page: number; pageSize: number }
export function parseListQuery(sp: URLSearchParams): ListQuery {
  const num = (k: string, d: number, min: number, max: number) => { const n = parseInt(sp.get(k) || '', 10); return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : d; };
  const sort = sp.get('sort');
  return { q: (sp.get('q') || '').trim().slice(0, 80), status: sp.get('status') || '', sort: sort === 'oldest' || sort === 'title' ? sort : 'newest', page: num('page', 1, 1, 10_000), pageSize: num('pageSize', 12, 1, 60) };
}

// 일반 사용자는 자기 프로젝트만, 관리자(와 인증을 끈 개발 모드)는 전부 본다
export function listProjects(user: User | null, authRequired: boolean, lq: ListQuery) {
  const seeAll = !authRequired || user?.role === 'admin';
  const where: string[] = [], args: any[] = [];
  if (!seeAll) { where.push('p.user_id=?'); args.push(user!.id); }
  const scope = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const f = [...where], fa = [...args];
  if (lq.q) { f.push('(p.title LIKE ? OR p.topic LIKE ?)'); fa.push(`%${lq.q}%`, `%${lq.q}%`); }
  if (lq.status) { f.push('p.status=?'); fa.push(lq.status); }
  const fw = f.length ? `WHERE ${f.join(' AND ')}` : '';
  const order = lq.sort === 'oldest' ? 'p.id ASC' : lq.sort === 'title' ? "COALESCE(NULLIF(p.title,''), p.topic) COLLATE NOCASE ASC" : 'p.id DESC';
  const total = one<{ n: number }>(`SELECT COUNT(*) n FROM projects p ${fw}`, ...fa)!.n;
  const rows = all<Project & { owner_email: string | null; clip_count: number }>(
    `SELECT p.id, p.title, p.topic, p.style, p.aspect, p.target_sec, p.status, p.stage, p.gen_mode, p.created_at, p.export_path, p.user_id, u.email AS owner_email,
            (SELECT COUNT(*) FROM clips c WHERE c.project_id=p.id) AS clip_count
     FROM projects p LEFT JOIN users u ON u.id=p.user_id ${fw} ORDER BY ${order} LIMIT ? OFFSET ?`, ...fa, lq.pageSize, (lq.page - 1) * lq.pageSize);
  const counts: Record<string, number> = {};
  for (const r of all<{ status: string; n: number }>(`SELECT status, COUNT(*) n FROM projects p ${scope} GROUP BY status`, ...args)) counts[r.status] = r.n;
  return {
    items: rows.map(r => ({ ...r, export_path: undefined, export_url: mediaUrl(r.export_path), running: isRunning(r.id) })),
    total, page: lq.page, pageSize: lq.pageSize, counts,
  };
}

// 여러 스타일을 고르면 첫 번째를 기본(mg_style)으로 삼고 목록은 검증해서 저장한다
function normStyles(body: Record<string, any>): Record<string, any> {
  if (body.mg_styles === undefined) return body;
  const list = projectMgSlugs({ mg_styles: body.mg_styles });
  return { ...body, mg_styles: list.join(',') || null, mg_style: list[0] || '' };
}

export function createProject(user: User | null, body: Record<string, any>): number {
  return insert('projects', { topic: '', ...normStyles(body), user_id: user && user.id ? user.id : null });
}

export function updateProject(pid: number, body: Record<string, any>) {
  guardIdle(pid);
  const fields = normStyles({ ...body });
  if (!Object.keys(fields).length) throw badRequest('바꿀 항목이 없습니다');
  setProject(pid, fields);
}

const FILE_DIRS = ['assets', 'tts', 'video', 'exports', 'vision', 'render'];
export function removeProject(pid: number) {
  guardIdle(pid);
  for (const d of FILE_DIRS) storage.removeDir(path.join(d, String(pid)));
  deleteProject(pid);
}

// 같은 사료·설정·사진으로 새 프로젝트를 만든다 (씬·클립·영상은 새로 생성)
export function duplicateProject(user: User | null, pid: number): number {
  const p = q.project(pid)!;
  const copy = insert('projects', {
    title: `${p.title || p.topic} (복사)`, topic: p.topic, source_text: p.source_text, style: p.style, aspect: p.aspect, target_sec: p.target_sec,
    audience: p.audience, perspective: p.perspective, voice_id: p.voice_id, character_voice_id: p.character_voice_id, gen_mode: p.gen_mode, notes: p.notes, mg_style: p.mg_style, mg_styles: p.mg_styles,
    user_id: user && user.id ? user.id : p.user_id,
  });
  const dir = path.join(DATA, 'assets', String(copy)); fs.mkdirSync(dir, { recursive: true });
  for (const a of q.assets(pid)) {
    if (!fs.existsSync(a.path)) continue;
    const dest = path.join(dir, path.basename(a.path)); fs.copyFileSync(a.path, dest);
    insert('assets', { project_id: copy, role: a.role, path: dest, filename: a.filename, mime: a.mime, note: a.note, sha256: a.sha256 ?? null, size_bytes: a.size_bytes ?? null });
  }
  return copy;
}
