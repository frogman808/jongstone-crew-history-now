// 프로젝트 화면용 합성 뷰 — 프로젝트 + 자료 + 씬 + 클립(테이크 포함) + 타임라인 + 이벤트 + 비용 + 렌더 상태
import { loadPatterns } from '../../pipeline/rag.ts';
import path from 'node:path';
import { DATA, env } from '../../config.ts';
import { q } from '../../db.ts';
import { notFound } from '../../core/errors.ts';
import { FALLBACK_KO, videoSeconds } from '../../pipeline/prompt.ts';
import { parseNeeds } from '../../pipeline/needs.ts';
import { clipBusy, isRunning } from '../../pipeline/orchestrator.ts';
import { renderJobs, projectOutputDir } from '../../pipeline/render.ts';

export const mediaUrl = (abs?: string | null) => abs && abs.startsWith(DATA) ? `/media/${abs.slice(DATA.length + 1).split(path.sep).map(encodeURIComponent).join('/')}` : null;

export function projectView(pid: number) {
  const p = q.project(pid); if (!p) throw notFound('프로젝트를 찾을 수 없습니다');
  const takes = q.takesOfProject(pid);
  const tl = q.timeline(pid);
  const job = renderJobs.get(pid);
  const notes = new Map(loadPatterns().map(n => [n.id, { id: n.id, name: n.name, source: n.source_type }]));
  return {
    project: { ...p, export_path: undefined, export_url: mediaUrl(p.export_path), running: isRunning(pid) },
    assets: q.assets(pid).map(a => ({ ...a, path: undefined, url: mediaUrl(a.path) })),
    scenes: q.scenes(pid).map(s => ({ ...s, needs_json: undefined, directions: JSON.parse(s.direction_ids || '[]').map((id: string) => notes.get(id)).filter(Boolean), asset_ids: JSON.parse(s.asset_ids), facts: JSON.parse(s.facts_json), needs: parseNeeds(s.needs_json) })),
    clips: q.clips(pid).map(c => ({
      ...c, busy: clipBusy(c.id), video_sec: videoSeconds(c), video_credits: Math.round(videoSeconds(c) * env.runwayCreditsPerSec()), tts_url: mediaUrl(c.tts_path), video_url: mediaUrl(c.video_path),
      tts_path: undefined, video_path: undefined,
      prompt_issues: JSON.parse(c.prompt_issues || '[]'), ref_asset_ids: JSON.parse(c.ref_asset_ids || '[]'),
      takes: takes.filter(t => t.clip_id === c.id).map(t => ({ ...t, path: undefined, url: mediaUrl(t.path), level_ko: t.fallback_level != null ? FALLBACK_KO[t.fallback_level] : null })),
    })),
    timeline: tl ? JSON.parse(tl.json) : null,
    events: q.events(pid),
    cost: q.projectCost(pid),
    render: job ? { ...job, path: undefined, url: mediaUrl(job.path) } : null,
    outputDir: projectOutputDir(pid),
  };
}
