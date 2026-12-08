// 렌더 작업 이력 — 내보내기(FFmpeg 합성) 한 건마다 한 줄. 서버가 재시작돼도 이력이 남고, 끝나지 못한 작업은 실패로 정리한다.
import { all, one, run } from '../db.ts';

export interface RenderJob { id: number; project_id: number; user_id: number | null; status: 'running' | 'done' | 'failed'; progress: number; output_path: string | null; error: string | null; started_at: string; finished_at: string | null }

export const renderJobsDb = {
  start: (projectId: number, userId: number | null) => Number(run('INSERT INTO render_jobs (project_id, user_id) VALUES (?,?)', projectId, userId).lastInsertRowid),
  progress: (id: number, progress: number) => run('UPDATE render_jobs SET progress=? WHERE id=?', progress, id),
  finish: (id: number, ok: boolean, o: { path?: string; error?: string }) =>
    run("UPDATE render_jobs SET status=?, progress=?, output_path=?, error=?, finished_at=datetime('now') WHERE id=?", ok ? 'done' : 'failed', ok ? 100 : one<{ p: number }>('SELECT progress p FROM render_jobs WHERE id=?', id)?.p ?? 0, o.path ?? null, o.error?.slice(0, 500) ?? null, id),
  byProject: (projectId: number, limit = 20) => all<RenderJob>('SELECT * FROM render_jobs WHERE project_id=? ORDER BY id DESC LIMIT ?', projectId, limit),
  failInterrupted: () => Number(run("UPDATE render_jobs SET status='failed', error='서버가 재시작되어 중단됨', finished_at=datetime('now') WHERE status='running'").changes),
  runningCount: () => one<{ n: number }>("SELECT COUNT(*) n FROM render_jobs WHERE status='running'")!.n,
};
