// /api/projects — 프로젝트 CRUD·복제·실행/중지·대본 수정·진행 스트림·렌더 이력
import fs from 'node:fs';
import { execFile } from 'node:child_process';
import type { Route } from '../../core/http.ts';
import { S } from '../../core/validate.ts';
import { badRequest, conflict } from '../../core/errors.ts';
import { openSse } from '../../core/sse.ts';
import { inc } from '../../core/metrics.ts';
import { q, log } from '../../db.ts';
import { renderJobsDb } from '../../db/jobs.ts';
import { applyScript, clipBusy, isRunning, startPlan, startRun, stopRun } from '../../pipeline/orchestrator.ts';
import { renderJobs, writeOutputFolder } from '../../pipeline/render.ts';
import { audit } from '../audit.ts';
import { projectView } from './projectView.ts';
import { PROJECT_SCHEMA, createProject, duplicateProject, guardIdle, listProjects, parseListQuery, removeProject, updateProject } from './projects.service.ts';

const pid = (ctx: { params: Record<string, string> }) => +ctx.params.id;

// 화면이 다시 그려져야 하는 변화(상태·단계·클립 진행·렌더)만 서명으로 만든다 — 서명이 바뀔 때만 SSE로 알린다
function signature(id: number) {
  const p = q.project(id);
  if (!p) return 'gone';
  const clips = q.clips(id).map(c => `${c.id}:${c.tts_status[0]}${c.prompt_status[0]}${c.video_status[0]}${clipBusy(c.id) ? 'b' : ''}${c.video_path ? 1 : 0}`).join(',');
  const r = renderJobs.get(id);
  return [p.status, p.stage, isRunning(id) ? 1 : 0, p.export_path ?? '', clips, r ? `${r.status}${r.progress}` : '', q.events(id, 1)[0]?.id ?? 0].join('|');
}

export const projectRoutes: Route[] = [
  {
    method: 'GET', path: '/api/projects', tag: '프로젝트', auth: 'user', summary: '프로젝트 목록 (검색 q · 상태 status · 정렬 sort · 페이지 page/pageSize)',
    handler: ctx => listProjects(ctx.user, ctx.settings.authRequired, parseListQuery(ctx.query)),
  },
  {
    method: 'POST', path: '/api/projects', tag: '프로젝트', auth: 'user', summary: '프로젝트 만들기',
    body: PROJECT_SCHEMA,
    handler(ctx) {
      const id = createProject(ctx.user, ctx.body);
      audit(ctx, 'project.create', { type: 'project', id });
      ctx.status = 201;
      return projectView(id);
    },
  },
  { method: 'GET', path: '/api/projects/:id', tag: '프로젝트', auth: 'user', resource: 'project', summary: '프로젝트 전체 보기(자료·씬·클립·타임라인·이벤트)', handler: ctx => projectView(pid(ctx)) },
  {
    method: 'PUT', path: '/api/projects/:id', tag: '프로젝트', auth: 'user', resource: 'project', summary: '프로젝트 설정 수정', body: PROJECT_SCHEMA,
    handler(ctx) { updateProject(pid(ctx), ctx.body); audit(ctx, 'project.update', { type: 'project', id: pid(ctx) }, Object.keys(ctx.body)); return projectView(pid(ctx)); },
  },
  {
    method: 'DELETE', path: '/api/projects/:id', tag: '프로젝트', auth: 'user', resource: 'project', summary: '프로젝트와 생성 파일 삭제',
    handler(ctx) { removeProject(pid(ctx)); audit(ctx, 'project.delete', { type: 'project', id: pid(ctx) }); return { ok: true }; },
  },
  {
    method: 'POST', path: '/api/projects/:id/duplicate', tag: '프로젝트', auth: 'user', resource: 'project', summary: '같은 사료·설정·사진으로 복제',
    handler(ctx) { const id = duplicateProject(ctx.user, pid(ctx)); audit(ctx, 'project.duplicate', { type: 'project', id }, { from: pid(ctx) }); ctx.status = 201; return projectView(id); },
  },

  {
    method: 'POST', path: '/api/projects/:id/plan', tag: '파이프라인', auth: 'user', resource: 'project', summary: '기획만 먼저 실행 — 씬 나누기와 필요한 이미지 요청까지 하고 멈춤 (restart=true면 기획을 다시)',
    body: S.obj({ restart: S.bool({ optional: true }) }),
    handler(ctx) {
      const p = q.project(pid(ctx))!;
      if (!p.source_text.trim() && !(p.notes || '').trim()) throw badRequest('사료 텍스트나 이야기를 입력하세요');
      if (isRunning(p.id)) throw conflict('이미 실행 중입니다');
      startPlan(p.id, { restart: !!ctx.body.restart });
      audit(ctx, 'pipeline.plan', { type: 'project', id: p.id }, { restart: !!ctx.body.restart });
      return projectView(p.id);
    },
  },
  {
    method: 'POST', path: '/api/projects/:id/run', tag: '파이프라인', auth: 'user', resource: 'project', summary: '생성 시작/재개 (restart=true면 처음부터)',
    body: S.obj({ restart: S.bool({ optional: true }) }),
    handler(ctx) {
      const p = q.project(pid(ctx))!;
      if (!p.source_text.trim() && !(p.notes || '').trim() && !q.scenes(p.id).length) throw badRequest('사료 텍스트나 연출 요청을 입력하세요');
      if (isRunning(p.id)) throw conflict('이미 실행 중입니다');
      startRun(p.id, { restart: !!ctx.body.restart });
      inc('pipeline_runs_started_total', { mode: p.gen_mode });
      audit(ctx, 'pipeline.run', { type: 'project', id: p.id }, { restart: !!ctx.body.restart, mode: p.gen_mode });
      return projectView(p.id);
    },
  },
  {
    method: 'POST', path: '/api/projects/:id/stop', tag: '파이프라인', auth: 'user', resource: 'project', summary: '실행 중지',
    handler(ctx) { stopRun(pid(ctx)); audit(ctx, 'pipeline.stop', { type: 'project', id: pid(ctx) }); return projectView(pid(ctx)); },
  },
  {
    method: 'PUT', path: '/api/projects/:id/script', tag: '파이프라인', auth: 'user', resource: 'project', summary: '대본 문서 수정 → 씬·클립 다시 구성',
    body: S.obj({ md: S.str({ max: 300_000, keepSpace: true }) }),
    handler(ctx) { guardIdle(pid(ctx)); applyScript(pid(ctx), ctx.body.md); return projectView(pid(ctx)); },
  },
  {
    method: 'GET', path: '/api/projects/:id/stream', tag: '파이프라인', auth: 'user', resource: 'project', summary: '진행 상황 스트림 (Server-Sent Events: change 이벤트)',
    handler(ctx) {
      const id = pid(ctx);
      const sse = openSse(ctx);
      inc('sse_connections_total');
      let last = signature(id), lastEvent = q.events(id, 1)[0]?.id ?? 0;
      sse.send('ready', { sig: last });
      const timer = setInterval(() => {
        const sig = signature(id);
        if (sig === last) return;
        last = sig;
        const fresh = q.events(id, 20).filter(e => e.id > lastEvent).reverse();
        if (fresh.length) lastEvent = fresh[fresh.length - 1].id;
        sse.send('change', { sig, events: fresh });
        if (sig === 'gone') sse.close();
      }, 1000);
      sse.onClose(() => clearInterval(timer));
    },
  },
  { method: 'GET', path: '/api/projects/:id/jobs', tag: '파이프라인', auth: 'user', resource: 'project', summary: '내보내기(렌더) 이력', handler: ctx => renderJobsDb.byProject(pid(ctx)).map(j => ({ ...j, output_path: undefined })) },
  {
    method: 'POST', path: '/api/projects/:id/open-folder', tag: '프로젝트', auth: 'admin', resource: 'project', summary: '산출 폴더 만들고 Finder로 열기 (서버 PC 전용)',
    handler(ctx) {
      const dir = writeOutputFolder(pid(ctx));
      if (process.platform === 'darwin' && fs.existsSync(dir)) execFile('open', [dir]);
      return { dir };
    },
  },
  {
    method: 'POST', path: '/api/projects/:id/log', tag: '프로젝트', auth: 'user', resource: 'project', summary: '이벤트 로그에 메모 남기기',
    body: S.obj({ message: S.str({ min: 1, max: 300 }) }),
    handler(ctx) { log(pid(ctx), ctx.body.message, 'info'); return { ok: true }; },
  },
];
