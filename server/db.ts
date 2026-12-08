// pipeline.db — 소스 자료·기획서·스타일·단계별 산출물과 진행 상태를 저장한다. (스키마: server/db/migrations.ts)
// 단계마다 상태 칼럼을 따로 두어, 실패한 단계만 다시 돌리고 앞 단계 결과물은 보존한다.
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DATA, env } from './config.ts';
import { migrate } from './db/migrate.ts';

export const db = new DatabaseSync(path.join(DATA, 'pipeline.db'));
db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
migrate(db);   // 스키마는 server/db/migrations.ts에서 번호 순서대로 관리한다

export type Stage = 'pending' | 'running' | 'done' | 'failed';
export interface Project {
  id: number; title: string; topic: string; source_text: string; style: string; aspect: string;
  target_sec: number; audience: string; perspective: string; voice_id: string | null; character_voice_id: string | null;
  gen_mode: string; notes: string; synopsis: string | null; plan_json: string | null; script_md: string | null;
  status: string; stage: string | null; error: string | null; started_at: string | null; finished_at: string | null;
  ready_ms: number | null; export_path: string | null; created_at: string; user_id: number | null;
  mg_style: string | null;   // Lemo-Opuscar 모션그래픽 스타일 slug (없으면 기존 방식)
  mg_styles: string | null;  // 고른 스타일 slug 목록(쉼표 구분) — 씬마다 어울리는 것을 배정한다
  ask_assets: number; assets_confirmed: number;   // 기획 후 필요한 이미지 요청 모드
}
export interface Asset { id: number; project_id: number; role: string; path: string; filename: string; mime: string; note: string; sha256?: string | null; size_bytes?: number | null }
export interface Scene {
  id: number; project_id: number; ord: number; title: string; summary: string | null; visual: string | null;
  speaker: string; mode: string; asset_ids: string; facts_json: string; text: string; manual: number;
  render: string | null;   // 기획서 힌트 'video' | 'motion'
  voice: string | null;    // 인물 대사 씬의 목소리 키
  needs_json: string;      // 기획이 요청한 이미지 목록
  mg_style: string | null; // 이 씬의 모션그래픽 스타일 slug
  direction_ids: string;   // 연출 근거가 된 지식베이스 노트 id
}
export interface Clip {
  id: number; project_id: number; scene_id: number; seq: number; text: string; directing: string;
  tts_status: Stage; tts_path: string | null; duration_ms: number | null; alignment_json: string | null; tts_error: string | null;
  prompt_status: Stage; prompt_text: string | null; prompt_summary: string | null; prompt_issues: string | null; ref_asset_ids: string | null; prompt_error: string | null;
  video_status: Stage; video_path: string | null; video_error: string | null; fallback_level: number | null; runway_task_id: string | null;
  kind: string | null;     // 'video' = 영상 생성(Seedance) · 'motion' = 모션그래픽 (모션그래픽 스타일을 고른 프로젝트)
}
export interface Take { id: number; clip_id: number; path: string; source: string; fallback_level: number | null; note: string | null; created_at: string }

export const all = <T>(sql: string, ...a: any[]) => db.prepare(sql).all(...a) as unknown as T[];
export const one = <T>(sql: string, ...a: any[]) => db.prepare(sql).get(...a) as unknown as T | undefined;
export const run = (sql: string, ...a: any[]) => db.prepare(sql).run(...a);

export const q = {
  projects: () => all<Project>('SELECT * FROM projects ORDER BY id DESC'),
  project: (id: number) => one<Project>('SELECT * FROM projects WHERE id=?', id),
  assets: (pid: number) => all<Asset>('SELECT * FROM assets WHERE project_id=? ORDER BY id', pid),
  asset: (id: number) => one<Asset>('SELECT * FROM assets WHERE id=?', id),
  scenes: (pid: number) => all<Scene>('SELECT * FROM scenes WHERE project_id=? ORDER BY ord', pid),
  scene: (id: number) => one<Scene>('SELECT * FROM scenes WHERE id=?', id),
  clips: (pid: number) => all<Clip>('SELECT c.* FROM clips c JOIN scenes s ON s.id=c.scene_id WHERE c.project_id=? ORDER BY s.ord, c.seq', pid),
  clipsOfScene: (sid: number) => all<Clip>('SELECT * FROM clips WHERE scene_id=? ORDER BY seq', sid),
  clip: (id: number) => one<Clip>('SELECT * FROM clips WHERE id=?', id),
  takes: (clipId: number) => all<Take>('SELECT * FROM takes WHERE clip_id=? ORDER BY id', clipId),
  takesOfProject: (pid: number) => all<Take>('SELECT t.* FROM takes t JOIN clips c ON c.id=t.clip_id WHERE c.project_id=? ORDER BY t.id', pid),
  take: (id: number) => one<Take>('SELECT * FROM takes WHERE id=?', id),
  timeline: (pid: number) => one<{ json: string }>('SELECT json FROM timelines WHERE project_id=?', pid),
  events: (pid: number, limit = 80) => all<any>('SELECT * FROM events WHERE project_id=? ORDER BY id DESC LIMIT ?', pid, limit),
  aiSpent: () => one<{ spent: number; calls: number }>('SELECT COALESCE(SUM(cost_usd),0) AS spent, COUNT(*) AS calls FROM ai_usage')!,
  projectCost: (pid: number) => {
    const claude_usd = one<{ v: number }>('SELECT COALESCE(SUM(cost_usd),0) v FROM ai_usage WHERE project_id=?', pid)!.v;
    const tts_chars = one<{ v: number }>('SELECT COALESCE(SUM(chars),0) v FROM tts_usage WHERE project_id=?', pid)!.v;
    const video_sec = one<{ v: number }>('SELECT COALESCE(SUM(seconds),0) v FROM video_usage WHERE project_id=?', pid)!.v;
    const claude_by = all<{ purpose: string; usd: number; calls: number }>(
      'SELECT COALESCE(purpose,\'기타\') purpose, COALESCE(SUM(cost_usd),0) usd, COUNT(*) calls FROM ai_usage WHERE project_id=? GROUP BY purpose ORDER BY usd DESC', pid);
    const tts_usd = tts_chars / 1000 * env.ttsUsdPer1k();
    const video_credits = one<{ v: number }>('SELECT COALESCE(SUM(COALESCE(credits, seconds * 30)),0) v FROM video_usage WHERE project_id=?', pid)!.v;
    const video_usd = video_credits * 0.01;
    return { claude_usd, tts_chars, video_sec, claude_by, tts_usd, video_usd, video_credits, total_usd: claude_usd + tts_usd + video_usd };
  },
};

export function insert(table: string, fields: Record<string, any>): number {
  const keys = Object.keys(fields);
  const r = db.prepare(`INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`).run(...keys.map(k => fields[k]));
  return Number(r.lastInsertRowid);
}
export function update(table: string, id: number, fields: Record<string, any>) {
  const keys = Object.keys(fields); if (!keys.length) return;
  db.prepare(`UPDATE ${table} SET ${keys.map(k => `${k}=?`).join(',')}${table === 'clips' ? ", updated_at=datetime('now')" : ''} WHERE id=?`)
    .run(...keys.map(k => fields[k] ?? null), id);
}
export const setClip = (id: number, f: Partial<Clip>) => update('clips', id, f);
export const setProject = (id: number, f: Partial<Project>) => update('projects', id, f);

export function log(projectId: number, message: string, level: 'info' | 'warn' | 'error' = 'info', clipId?: number) {
  run('INSERT INTO events (project_id, clip_id, level, message) VALUES (?,?,?,?)', projectId, clipId ?? null, level, message);
  (level === 'error' ? console.error : console.log)(`[p${projectId}${clipId ? `/c${clipId}` : ''}] ${message}`);
}

export function deleteProject(pid: number) {
  for (const c of all<{ id: number }>('SELECT id FROM clips WHERE project_id=?', pid)) run('DELETE FROM takes WHERE clip_id=?', c.id);
  for (const t of ['clips', 'scenes', 'assets', 'events', 'render_jobs']) run(`DELETE FROM ${t} WHERE project_id=?`, pid);
  run('DELETE FROM timelines WHERE project_id=?', pid);
  run('DELETE FROM projects WHERE id=?', pid);
}
