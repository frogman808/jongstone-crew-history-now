// 타임라인 저장·동기화·내보내기(FFmpeg 렌더) 라우트
import type { Route } from '../../core/http.ts';
import { S, type Schema } from '../../core/validate.ts';
import { badRequest, conflict } from '../../core/errors.ts';
import { inc, observe } from '../../core/metrics.ts';
import { q } from '../../db.ts';
import { renderJobsDb } from '../../db/jobs.ts';
import { saveTimeline, syncTimeline } from '../../pipeline/orchestrator.ts';
import { renderJobs, renderTimeline } from '../../pipeline/render.ts';
import type { Timeline } from '../../../shared/timeline.ts';
import { audit } from '../audit.ts';
import { projectView } from './projectView.ts';

const item: Schema = S.obj({
  id: S.str({ min: 1, max: 40 }), clipId: S.int({ min: 1 }), takeId: S.int({ min: 1, optional: true, nullable: true }),
  in: S.num({ min: 0, max: 36_000 }), out: S.num({ min: 0, max: 36_000 }),
  transition: S.str({ enum: ['cut', 'fade', 'zoom'] }), subtitle: S.str({ max: 600, optional: true, nullable: true, keepSpace: true }),
  volume: S.num({ min: 0, max: 2 }), audioOffset: S.num({ min: 0, max: 600, optional: true }),
});
const TIMELINE_PROPS: Record<string, Schema> = {
  version: S.int({ min: 1, max: 1 }),
  items: S.arr(item, { max: 3000 }),
  settings: S.obj({ burnSubtitles: S.bool(), subtitleScale: S.num({ min: 0.3, max: 3 }), fadeSec: S.num({ min: 0, max: 5 }) }),
};
export const TIMELINE_SCHEMA: Schema = S.obj(TIMELINE_PROPS);

// 다른 프로젝트의 클립·테이크를 끼워 넣지 못하게 막는다
export function assertTimelineBelongs(pid: number, tl: Timeline) {
  const clipIds = new Set(q.clips(pid).map(c => c.id));
  for (const it of tl.items) {
    if (!clipIds.has(it.clipId)) throw badRequest(`이 프로젝트의 클립이 아닙니다 (clipId ${it.clipId})`);
    if (it.takeId != null && q.take(it.takeId)?.clip_id !== it.clipId) throw badRequest(`클립 ${it.clipId}의 테이크가 아닙니다 (takeId ${it.takeId})`);
    if (it.out <= it.in) throw badRequest('트림 끝은 시작보다 뒤여야 합니다');
  }
}

export const timelineRoutes: Route[] = [
  {
    method: 'PUT', path: '/api/projects/:id/timeline', tag: '타임라인', auth: 'user', resource: 'project', summary: '타임라인 저장 (자동 저장)',
    body: S.obj({ timeline: TIMELINE_SCHEMA }),
    handler(ctx) { const pid = +ctx.params.id; assertTimelineBelongs(pid, ctx.body.timeline); saveTimeline(pid, ctx.body.timeline); return { ok: true }; },
  },
  {
    method: 'POST', path: '/api/projects/:id/timeline/sync', tag: '타임라인', auth: 'user', resource: 'project', summary: '준비된 클립으로 타임라인 만들기·갱신',
    async handler(ctx) { await syncTimeline(+ctx.params.id); return projectView(+ctx.params.id); },
  },
  {
    method: 'POST', path: '/api/projects/:id/render', tag: '타임라인', auth: 'user', resource: 'project', summary: '최종 영상 내보내기 (FFmpeg 합성, 비동기)',
    body: S.obj({ timeline: S.obj(TIMELINE_PROPS, { optional: true }) }),
    async handler(ctx) {
      const pid = +ctx.params.id;
      if (renderJobs.get(pid)?.status === 'running') throw conflict('이미 렌더링 중입니다');
      const stored = q.timeline(pid);
      const tl: Timeline = ctx.body.timeline || (stored ? JSON.parse(stored.json) : await syncTimeline(pid));
      assertTimelineBelongs(pid, tl);
      saveTimeline(pid, tl);
      const jobId = renderJobsDb.start(pid, ctx.user?.id || null);
      const t0 = Date.now();
      const tick = setInterval(() => renderJobsDb.progress(jobId, renderJobs.get(pid)?.progress ?? 0), 2000); tick.unref();
      renderTimeline(pid, tl).then(file => {
        renderJobsDb.finish(jobId, true, { path: file }); inc('render_jobs_total', { status: 'done' }); observe('render_duration_seconds', {}, (Date.now() - t0) / 1000);
      }).catch(e => {
        renderJobsDb.finish(jobId, false, { error: e.message }); inc('render_jobs_total', { status: 'failed' });
      }).finally(() => clearInterval(tick));
      audit(ctx, 'render.start', { type: 'project', id: pid }, { jobId, items: tl.items.length });
      await new Promise(r => setTimeout(r, 50));
      return projectView(pid);
    },
  },
];
