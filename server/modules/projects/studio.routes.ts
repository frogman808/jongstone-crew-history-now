// 자료·씬·클립 라우트 — 에디터와 기획서 화면이 쓰는 세부 편집 API
import path from 'node:path';
import type { Route } from '../../core/http.ts';
import { S } from '../../core/validate.ts';
import { badRequest, conflict, notFound } from '../../core/errors.ts';
import { ROLES } from '../../config.ts';
import { q, insert, update, setClip, run, type Clip } from '../../db.ts';
import { checkPrompt, clipRefs } from '../../pipeline/prompt.ts';
import { spokenText } from '../../pipeline/ttsText.ts';
import { RESET, clipBusy, editMotionClip, isRunning, regenerateClip, renumber, resplitScene, startRun, syncScriptFromScenes, syncTimeline } from '../../pipeline/orchestrator.ts';
import { MotionCodeError } from '../../pipeline/motion.ts';
import { parseNeeds } from '../../pipeline/needs.ts';
import { storage } from '../../storage/index.ts';
import { audit } from '../audit.ts';
import { projectView } from './projectView.ts';
import { guardIdle } from './projects.service.ts';
import { safeName, saveUploads } from './assets.service.ts';

const id = (ctx: { params: Record<string, string> }) => +ctx.params.id;
const clipOf = (cid: number) => q.clip(cid) ?? (() => { throw notFound('클립을 찾을 수 없습니다'); })();
const sceneOf = (sid: number) => q.scene(sid) ?? (() => { throw notFound('씬을 찾을 수 없습니다'); })();

// 기획이 요청한 이미지 한 칸 — 씬과 요청 번호로 찾는다
function needOf(ctx: { params: Record<string, string> }) {
  const s = sceneOf(id(ctx)); guardIdle(s.project_id);
  const needs = parseNeeds(s.needs_json), need = needs.find(n => n.id === ctx.params.nid);
  if (!need) throw notFound('이미지 요청을 찾을 수 없습니다');
  return { s, needs, need };
}

export const assetRoutes: Route[] = [
  {
    method: 'POST', path: '/api/scenes/:id/needs/:nid/upload', tag: '자료', auth: 'user', resource: 'scene', multipart: true, summary: 'AI가 요청한 이미지 한 칸에 사진 올리기 (files[] 한 장)',
    async handler(ctx) {
      const { s, needs, need } = needOf(ctx);
      const form = ctx.form!;
      const files = form.getAll('files').filter((f): f is File => typeof f !== 'string');
      if (files.length !== 1) throw badRequest('한 칸에는 이미지 한 장을 올려 주세요');
      form.set('roles', need.role); form.set('notes', need.label);
      const r = await saveUploads(s.project_id, form, ctx.settings.maxUploadMb);
      const aid = r.ids[0]; if (!aid) throw badRequest('이미지를 저장하지 못했습니다');
      const ids: number[] = JSON.parse(s.asset_ids); if (!ids.includes(aid)) ids.push(aid);
      need.asset_id = aid; need.skipped = false;
      update('scenes', s.id, { asset_ids: JSON.stringify(ids), needs_json: JSON.stringify(needs) });
      audit(ctx, 'asset.upload', { type: 'scene', id: s.id }, { need: need.id });
      return projectView(s.project_id);
    },
  },
  {
    method: 'POST', path: '/api/scenes/:id/needs/:nid/skip', tag: '자료', auth: 'user', resource: 'scene', summary: 'AI가 요청한 이미지를 건너뛰기 (건너뛴 칸은 이미지 없이 만듭니다)',
    body: S.obj({ skip: S.bool() }),
    handler(ctx) {
      const { s, needs, need } = needOf(ctx);
      need.skipped = !!ctx.body.skip;
      if (need.skipped && need.asset_id != null) { need.asset_id = null; }
      update('scenes', s.id, { needs_json: JSON.stringify(needs) });
      return projectView(s.project_id);
    },
  },
  {
    method: 'POST', path: '/api/projects/:id/assets/confirm', tag: '자료', auth: 'user', resource: 'project', summary: '이미지 요청 단계를 마치고 이어서 생성 (올리지 않은 칸은 이미지 없이 진행)',
    handler(ctx) {
      const p = q.project(id(ctx))!;
      if (isRunning(p.id)) throw conflict('이미 실행 중입니다');
      update('projects', p.id, { assets_confirmed: 1 });
      startRun(p.id);
      audit(ctx, 'pipeline.run', { type: 'project', id: p.id }, { resume: 'assets' });
      return projectView(p.id);
    },
  },
  {
    method: 'POST', path: '/api/projects/:id/upload', tag: '자료', auth: 'user', resource: 'project', multipart: true, summary: '사진·참고 영상·사료 텍스트 업로드 (files[] + roles[] + notes[])',
    async handler(ctx) {
      const r = await saveUploads(id(ctx), ctx.form!, ctx.settings.maxUploadMb);
      audit(ctx, 'asset.upload', { type: 'project', id: id(ctx) }, r);
      return { ...projectView(id(ctx)), upload: r };
    },
  },
  {
    method: 'PUT', path: '/api/assets/:id', tag: '자료', auth: 'user', resource: 'asset', summary: '자료 설명·역할 수정',
    body: S.obj({ note: S.str({ max: 300, optional: true, keepSpace: true }), role: S.str({ enum: ROLES, optional: true }) }),
    handler(ctx) {
      const a = q.asset(id(ctx))!;
      update('assets', a.id, ctx.body);
      return projectView(a.project_id);
    },
  },
  {
    method: 'DELETE', path: '/api/assets/:id', tag: '자료', auth: 'user', resource: 'asset', summary: '자료 삭제',
    handler(ctx) {
      const a = q.asset(id(ctx))!;
      storage.remove(a.path); run('DELETE FROM assets WHERE id=?', a.id);
      audit(ctx, 'asset.delete', { type: 'asset', id: a.id });
      return projectView(a.project_id);
    },
  },
];

export const sceneRoutes: Route[] = [
  {
    method: 'PUT', path: '/api/scenes/:id', tag: '씬', auth: 'user', resource: 'scene', summary: '씬 수정 (대본·장면 묘사·레퍼런스·방식)',
    body: S.obj({
      title: S.str({ max: 120, optional: true }), visual: S.str({ max: 4000, optional: true, keepSpace: true }), summary: S.str({ max: 2000, optional: true, keepSpace: true }),
      speaker: S.str({ max: 40, optional: true }), mode: S.str({ enum: ['narration', 'character'], optional: true }),
      render: S.str({ enum: ['video', 'motion'], optional: true }), voice: S.str({ max: 20, optional: true }), mg_style: S.str({ max: 60, optional: true }),
      asset_ids: S.arr(S.int({ min: 1 }), { max: 60, optional: true }), text: S.str({ max: 20_000, optional: true, keepSpace: true }),
    }),
    handler(ctx) {
      const s = sceneOf(id(ctx)); guardIdle(s.project_id);
      const b = ctx.body, f: Record<string, any> = {};
      for (const k of ['title', 'visual', 'summary', 'speaker', 'mode', 'render', 'voice', 'mg_style']) if (b[k] !== undefined) f[k] = b[k];
      if (b.visual !== undefined) f.direction_ids = '[]';   // 장면 묘사를 고치면 연출 노트를 새 묘사로 다시 찾는다
      if (b.asset_ids) f.asset_ids = JSON.stringify(b.asset_ids);
      if (b.text !== undefined && b.text !== s.text) f.text = b.text;
      update('scenes', s.id, f);
      if (f.text !== undefined) resplitScene(s.id); else syncScriptFromScenes(s.project_id);
      // 장면 묘사·레퍼런스·방식이 바뀌면 그 씬 클립의 프롬프트·영상은 다시 만들어야 한다
      if (f.visual !== undefined || f.asset_ids !== undefined || f.mode !== undefined || f.mg_style !== undefined)
        for (const c of q.clipsOfScene(s.id)) setClip(c.id, { ...RESET.prompt, ...RESET.video, ref_asset_ids: null } as Partial<Clip>);
      return projectView(s.project_id);
    },
  },
  {
    method: 'POST', path: '/api/scenes/:id/merge', tag: '씬', auth: 'user', resource: 'scene', summary: '클립 여러 개를 하나로 합치기',
    body: S.obj({ ids: S.arr(S.int({ min: 1 }), { max: 200 }) }),
    handler(ctx) {
      const s = sceneOf(id(ctx)); guardIdle(s.project_id);
      const clips = q.clipsOfScene(s.id).filter(c => ctx.body.ids.includes(c.id));
      if (clips.length < 2) throw badRequest('합칠 클립을 2개 이상 선택하세요');
      const [first, ...rest] = clips;
      setClip(first.id, { text: clips.map(c => c.text).join(' '), ...RESET.tts, ...RESET.prompt, ...RESET.video } as Partial<Clip>);
      for (const c of rest) { run('DELETE FROM takes WHERE clip_id=?', c.id); run('DELETE FROM clips WHERE id=?', c.id); }
      renumber(s.id); update('scenes', s.id, { manual: 1 }); syncScriptFromScenes(s.project_id);
      return projectView(s.project_id);
    },
  },
  {
    method: 'POST', path: '/api/scenes/:id/delete', tag: '씬', auth: 'user', resource: 'scene', summary: '클립 여러 개 삭제',
    body: S.obj({ ids: S.arr(S.int({ min: 1 }), { max: 200 }) }),
    handler(ctx) {
      const s = sceneOf(id(ctx)); guardIdle(s.project_id);
      for (const cid of ctx.body.ids) { run('DELETE FROM takes WHERE clip_id=? AND clip_id IN (SELECT id FROM clips WHERE scene_id=?)', cid, s.id); run('DELETE FROM clips WHERE id=? AND scene_id=?', cid, s.id); }
      renumber(s.id); update('scenes', s.id, { manual: 1 }); syncScriptFromScenes(s.project_id);
      return projectView(s.project_id);
    },
  },
  {
    method: 'POST', path: '/api/scenes/:id/resplit', tag: '씬', auth: 'user', resource: 'scene', summary: '씬 대본을 15초 단위로 다시 분할',
    handler(ctx) { const s = sceneOf(id(ctx)); guardIdle(s.project_id); resplitScene(s.id); return projectView(s.project_id); },
  },
];

export const clipRoutes: Route[] = [
  {
    method: 'PUT', path: '/api/clips/:id', tag: '클립', auth: 'user', resource: 'clip', summary: '클립 수정 (대사·디렉팅·레퍼런스·프롬프트)',
    body: S.obj({
      text: S.str({ min: 1, max: 4000, optional: true, keepSpace: true }), directing: S.str({ max: 1000, optional: true, keepSpace: true }),
      ref_asset_ids: S.arr(S.int({ min: 1 }), { max: 20, optional: true }), prompt_text: S.str({ max: 15_000, optional: true, keepSpace: true }),
    }),
    handler(ctx) {
      const c = clipOf(id(ctx)); const b = ctx.body, f: Record<string, any> = {};
      if (b.text !== undefined && b.text !== c.text) Object.assign(f, { text: b.text }, RESET.tts, RESET.prompt, RESET.video);
      if (b.directing !== undefined) f.directing = b.directing;
      if (b.ref_asset_ids) f.ref_asset_ids = JSON.stringify(b.ref_asset_ids);
      if (b.prompt_text !== undefined) {
        const scene = q.scene(c.scene_id);
        const issues = checkPrompt(b.prompt_text, clipRefs({ ...c, ...f }, scene, q.assets(c.project_id)), { character: scene?.mode === 'character', dialogue: spokenText(c.text) });
        Object.assign(f, { prompt_text: b.prompt_text, prompt_status: 'done', prompt_issues: JSON.stringify(issues) }, RESET.video);
      }
      setClip(c.id, f);
      if (f.text) { update('scenes', c.scene_id, { manual: 1 }); syncScriptFromScenes(c.project_id); }
      return projectView(c.project_id);
    },
  },
  {
    method: 'POST', path: '/api/clips/:id/regenerate', tag: '클립', auth: 'user', resource: 'clip', summary: '클립 재생성 (tts · prompt · video 단계부터)',
    body: S.obj({ from: S.str({ enum: ['tts', 'prompt', 'video'], optional: true }) }),
    handler(ctx) {
      const c = clipOf(id(ctx));
      regenerateClip(c.id, ctx.body.from || 'video');
      audit(ctx, 'clip.regenerate', { type: 'clip', id: c.id }, { from: ctx.body.from || 'video' });
      return projectView(c.project_id);
    },
  },
  {
    method: 'POST', path: '/api/clips/:id/motion-code', tag: '클립', auth: 'user', resource: 'clip', summary: '모션그래픽 코드를 고쳐 검사 → 렌더 → 새 테이크 (실패하면 기존 영상 유지)',
    body: S.obj({ html: S.str({ min: 1, max: 200_000, keepSpace: true }) }),
    async handler(ctx) {
      const c = clipOf(id(ctx));
      if (!/data-composition-id/.test(c.prompt_text || '')) throw badRequest('모션그래픽 클립이 아닙니다');
      if (clipBusy(c.id) || isRunning(c.project_id)) throw conflict('이 클립 또는 프로젝트가 이미 생성 중입니다');
      try { await editMotionClip(c.id, ctx.body.html); }
      catch (e: any) { if (e instanceof MotionCodeError) throw badRequest(e.message); throw e; }
      audit(ctx, 'clip.motion_code', { type: 'clip', id: c.id });
      return projectView(c.project_id);
    },
  },
  {
    method: 'POST', path: '/api/clips/:id/upload-video', tag: '클립', auth: 'user', resource: 'clip', multipart: true, summary: '직접 만든 영상 올려 테이크로 사용',
    async handler(ctx) {
      const c = clipOf(id(ctx));
      const f = ctx.form!.getAll('files').find((x): x is File => typeof x !== 'string');
      if (!f) throw badRequest('파일이 없습니다');
      if (!/^video\//.test(f.type)) throw badRequest('영상 파일만 올릴 수 있습니다');
      if (f.size > ctx.settings.maxUploadMb * 1024 * 1024) throw badRequest(`${ctx.settings.maxUploadMb}MB를 넘습니다`);
      const stored = storage.save(path.join('video', String(c.project_id)), `clip_${c.id}_upload_${safeName(f.name)}`, Buffer.from(await f.arrayBuffer()));
      insert('takes', { clip_id: c.id, path: stored.path, source: 'upload', note: f.name });
      setClip(c.id, { video_path: stored.path, video_status: 'done', video_error: null, fallback_level: null });
      await syncTimeline(c.project_id);
      return projectView(c.project_id);
    },
  },
  {
    method: 'PUT', path: '/api/clips/:id/take', tag: '클립', auth: 'user', resource: 'clip', summary: '이 클립이 쓸 테이크 선택',
    body: S.obj({ takeId: S.int({ min: 1 }) }),
    handler(ctx) {
      const c = clipOf(id(ctx)); const t = q.take(ctx.body.takeId);
      if (!t || t.clip_id !== c.id) throw badRequest('테이크를 찾을 수 없습니다');
      setClip(c.id, { video_path: t.path, video_status: 'done', fallback_level: t.fallback_level });
      return projectView(c.project_id);
    },
  },
];
