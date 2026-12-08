// 파이프라인 오케스트레이터
//   기획(Claude) → 헤더 대본 → 15초 분할 → [클립마다 TTS → 프롬프트 → 영상] 병렬 → 타임라인 → export
//   각 단계 결과는 DB에 저장되고, 다시 실행하면 done이 아닌 단계만 돌린다 (실패 단계 자동 재생성).
import { CPS, env } from '../config.ts';
import { db, insert, log, q, run, setClip, setProject, update, type Clip, type Project, type Scene } from '../db.ts';
import { probeDurationMs } from '../media.ts';
import { buildScriptMarkdown, parseScript, splitIntoClips } from './script.ts';
import { planOffline, planWithClaude, verifyFacts, type Plan, type PlanScene } from './planner.ts';
import { elevenTTS, offlineTTS } from './tts.ts';
import { NARRATION_VOICES, resolveCharVoice } from './voices.ts';
import { normalizeNeeds, parseNeeds, pendingNeeds, PauseForAssets } from './needs.ts';
import { buildTemplatePrompt, checkPrompt, clipRefs, writePromptWithClaude } from './prompt.ts';
import { generateVideo } from './video.ts';
import { authorComposition, isMotion, templateComposition, keepPreviousCode, renderEditedMotion } from './motion.ts';
import { assignKinds, splitForSeedance } from './mix.ts';
import { Semaphore } from './semaphore.ts';
import { renderTimeline } from './render.ts';
import { abortClaude, resetClaudeAbort } from './claude.ts';
import { defaultTimeline, newItem, type Timeline } from '../../shared/timeline.ts';

// 단계별 동시 실행 수 — 모션그래픽 작성(motion)과 시댄스 프롬프트(prompt)는 줄을 따로 서서 서로 막지 않는다
const sem = {
  tts: new Semaphore(3), prompt: new Semaphore(3), motion: new Semaphore(env.claudeConcurrency()),
  video: new Semaphore(env.runwayConcurrency()), render: new Semaphore(env.mgConcurrency()), local: new Semaphore(2),
};

async function retry<T>(fn: () => Promise<T>, tries: number, onFail: (e: Error, n: number) => void): Promise<T> {
  for (let n = 1; ; n++) {
    try { return await fn(); } catch (e: any) {
      onFail(e, n);
      if (closing || n >= tries || /사용자가 중지|aborted|API_KEY|401|402|거절/.test(e.message)) throw e;
      await new Promise(r => setTimeout(r, 1500 * 2 ** (n - 1)));
    }
  }
}

export const runs = new Map<number, { stopped: boolean }>();
let closing = false;   // 서버 종료 중 — 이때 끊긴 작업은 실패로 확정하지 않는다
const clipJobs = new Set<number>();
export const isRunning = (pid: number) => runs.has(pid);
export const clipBusy = (cid: number) => clipJobs.has(cid);

// ─── 기획서 / 대본 적용 ─────────────────────────────────────
export function applyPlan(p: Project, plan: Plan) {
  const facts = plan.scenes.map(s => verifyFacts(p.source_text, s.facts_used || []));
  setProject(p.id, { title: p.title?.trim() || plan.title, synopsis: plan.synopsis, plan_json: JSON.stringify(plan) });
  const md = buildScriptMarkdown(plan.scenes.map(s => ({ title: s.title, speaker: s.speaker, mode: s.mode, text: s.narration })));
  applyScript(p.id, md, plan.scenes.map((s, i) => ({ ...s, facts: facts[i] })));
  const all = facts.flat(); const ok = all.filter(f => f.verified).length;
  const noted = [...new Set(plan.scenes.flatMap(s => s.direction_ids || []))];
  if (noted.length) log(p.id, `연출 노트 ${noted.length}개를 근거로 기획: ${noted.join(', ')}`);
  log(p.id, `기획서 생성: 씬 ${plan.scenes.length}개, 사료 근거 ${ok}/${all.length}개 원문 대조 확인`, ok < all.length ? 'warn' : 'info');
}

// 헤더 대본 → 씬·클립. 제목이 같은 씬의 메타데이터와, 문장이 같은 클립의 산출물(TTS·프롬프트·영상)은 보존한다
export function applyScript(pid: number, md: string, meta?: (PlanScene & { facts: { quote: string; verified: boolean }[] })[]) {
  const parsed = parseScript(md);
  if (!parsed.length) throw new Error('대본에서 씬을 찾지 못했습니다');
  const oldScenes = q.scenes(pid), oldClips = q.clips(pid);
  db.exec('BEGIN');
  try {
    run('DELETE FROM scenes WHERE project_id=?', pid);
    const usedClipIds = new Set<number>();
    parsed.forEach((s, i) => {
      const m = meta?.[i]; const prev = oldScenes.find(o => o.title === s.title) || (meta ? undefined : oldScenes[i]);
      const sid = insert('scenes', {
        project_id: pid, ord: i + 1, title: s.title, speaker: s.speaker, mode: m?.mode || s.mode, text: s.text,
        summary: m?.summary ?? prev?.summary ?? null, visual: m?.visual ?? prev?.visual ?? null, render: m?.render ?? prev?.render ?? null, voice: m?.voice ?? prev?.voice ?? null, mg_style: m?.mg_style ?? prev?.mg_style ?? null,
        needs_json: m ? JSON.stringify(normalizeNeeds(m.needs, parseNeeds(prev?.needs_json))) : prev?.needs_json ?? '[]',
        asset_ids: JSON.stringify(m?.asset_ids ?? JSON.parse(prev?.asset_ids || '[]')),
        direction_ids: m ? JSON.stringify(m.direction_ids || []) : prev?.direction_ids ?? '[]',
        facts_json: JSON.stringify(m?.facts ?? JSON.parse(prev?.facts_json || '[]')),
      });
      splitIntoClips(s.text).forEach((text, k) => {
        const reuse = oldClips.find(c => c.text === text && !usedClipIds.has(c.id));
        if (reuse) { usedClipIds.add(reuse.id); update('clips', reuse.id, { scene_id: sid, seq: k + 1 }); }
        else insert('clips', { project_id: pid, scene_id: sid, seq: k + 1, text });
      });
    });
    for (const c of oldClips.filter(c => !usedClipIds.has(c.id))) { run('DELETE FROM takes WHERE clip_id=?', c.id); run('DELETE FROM clips WHERE id=?', c.id); }
    setProject(pid, { script_md: md });
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}

export function resplitScene(sceneId: number) {
  const s = q.scene(sceneId)!; const old = q.clipsOfScene(sceneId);
  const used = new Set<number>();
  splitIntoClips(s.text).forEach((text, k) => {
    const reuse = old.find(c => c.text === text && !used.has(c.id));
    if (reuse) { used.add(reuse.id); update('clips', reuse.id, { seq: k + 1 }); }
    else insert('clips', { project_id: s.project_id, scene_id: sceneId, seq: k + 1, text });
  });
  for (const c of old.filter(c => !used.has(c.id))) { run('DELETE FROM takes WHERE clip_id=?', c.id); run('DELETE FROM clips WHERE id=?', c.id); }
  update('scenes', sceneId, { manual: 0 });
  syncScriptFromScenes(s.project_id);
}
export function renumber(sceneId: number) { q.clipsOfScene(sceneId).forEach((c, i) => update('clips', c.id, { seq: i + 1 })); }

// 클립을 손으로 합치거나 지우면 씬 본문도 클립 문장으로 다시 쓰고 대본 문서를 갱신한다
export function syncScriptFromScenes(pid: number) {
  for (const s of q.scenes(pid)) if (s.manual) update('scenes', s.id, { text: q.clipsOfScene(s.id).map(c => c.text).join(' ') });
  setProject(pid, { script_md: buildScriptMarkdown(q.scenes(pid).map(s => ({ title: s.title, speaker: s.speaker, mode: s.mode, text: s.text }))) });
}

export const RESET = {
  tts: { tts_status: 'pending', tts_path: null, duration_ms: null, alignment_json: null, tts_error: null },
  prompt: { prompt_status: 'pending', prompt_text: null, prompt_summary: null, prompt_issues: null, prompt_error: null },
  video: { video_status: 'pending', video_path: null, video_error: null, fallback_level: null, runway_task_id: null },
} as const;

// ─── 클립 단위 처리 ─────────────────────────────────────────
async function ttsClip(p: Project, clipId: number, signal: { stopped: boolean }) {
  const fresh = () => q.clip(clipId)!;
  const sceneOf = (c: Clip): Scene | undefined => q.scene(c.scene_id);
  const clip = fresh(); if (!clip) return;
  if (clip.tts_status !== 'done') {
    await sem.tts.use(async () => {
      if (signal.stopped) return;
      setClip(clipId, { tts_status: 'running', tts_error: null });
      try {
        const sc = sceneOf(clip);
        const voice = sc?.mode === 'character' ? resolveCharVoice(sc.voice, p.character_voice_id) : p.voice_id || env.elevenVoice() || NARRATION_VOICES[0].id;
        const r = await retry(() => p.gen_mode === 'offline' ? offlineTTS(clip) : elevenTTS(clip, voice), 3,
          (e, n) => log(p.id, `TTS 실패 ${n}회: ${e.message}`, 'warn', clipId));
        setClip(clipId, { ...r, tts_status: 'done' });
        if (r.duration_ms > 15500) log(p.id, `TTS ${(r.duration_ms / 1000).toFixed(1)}초 — 15초 초과, 클립을 나누는 것을 권장`, 'warn', clipId);
      } catch (e: any) { setClip(clipId, { tts_status: 'failed', tts_error: e.message }); }
    });
  }
}

async function processClip(p: Project, clipId: number, signal: { stopped: boolean }) {
  const fresh = () => q.clip(clipId)!;
  const sceneOf = (c: Clip): Scene | undefined => q.scene(c.scene_id);
  if (!fresh()) return;
  if (fresh().tts_status !== 'done') await ttsClip(p, clipId, signal);
  let clip = fresh();
  if (clip.tts_status !== 'done') return;

  if (clip.prompt_status !== 'done') {
    await (isMotion(p, sceneOf(clip), clip) ? sem.motion : sem.prompt).use(async () => {
      if (signal.stopped) return;
      setClip(clipId, { prompt_status: 'running', prompt_error: null });
      const scene = sceneOf(clip), assets = q.assets(p.id);
      try {
        // 모션그래픽: '프롬프트'는 영상 모델 프롬프트가 아니라 HyperFrames 구성(HTML) — Claude가 선택한 스타일 지침으로 쓴다
        if (isMotion(p, scene, clip)) {
          const started = Date.now();
          const all = q.clips(p.id); const idx = all.findIndex(c => c.id === clipId) + 1;
          const useClaude = p.gen_mode !== 'offline' && !!env.anthropicKey();
          const m = useClaude
            ? await retry(() => authorComposition(p, scene, clip, assets, idx, all.length), 2, (e, n) => log(p.id, `모션그래픽 구성 작성 실패 ${n}회: ${e.message}`, 'warn', clipId))
            : await templateComposition(p, scene, clip, assets);
          setClip(clipId, { prompt_text: m.html, prompt_summary: m.summary, ref_asset_ids: JSON.stringify(m.asset_ids), prompt_issues: '[]', prompt_status: 'done' });
          log(p.id, `모션그래픽 구성 작성 완료 (${Math.round((Date.now() - started) / 1000)}초)`, 'info', clipId);
          return;
        }
        let r: any;
        if (p.gen_mode !== 'offline' && env.anthropicKey() && clip.kind !== 'still') {   // 사진 모션 클립은 영상 프롬프트에 비용을 쓰지 않는다
          try { r = await retry(() => writePromptWithClaude(p, scene, clip, assets), 2, (e, n) => log(p.id, `프롬프트 작성 실패 ${n}회: ${e.message}`, 'warn', clipId)); }
          catch (e: any) { if (signal.stopped) throw e; log(p.id, `Claude 프롬프트 실패 → 스타일 템플릿으로 대체: ${e.message}`, 'warn', clipId); }
        }
        if (!r) {
          const refs = clipRefs(clip, scene, assets);
          r = buildTemplatePrompt(p, scene, clip, refs);
          r.issues = checkPrompt(r.prompt_text, refs, { character: scene?.mode === 'character' });
        }
        setClip(clipId, { prompt_text: r.prompt_text, prompt_summary: r.prompt_summary, ref_asset_ids: JSON.stringify(r.asset_ids), prompt_issues: JSON.stringify(r.issues || []), prompt_status: 'done' });
        if (r.patterns?.length) log(p.id, `연출 패턴 적용: ${r.patterns.join(', ')}`, 'info', clipId);
        if (r.issues?.length) log(p.id, `프롬프트 체크리스트 경고: ${r.issues.join(' / ')}`, 'warn', clipId);
      } catch (e: any) { setClip(clipId, signal.stopped ? { prompt_status: 'pending' } : { prompt_status: 'failed', prompt_error: e.message }); }
    });
    clip = fresh();
    if (clip.prompt_status !== 'done') return;
  }

  if (clip.video_status !== 'done') {
    const lane = isMotion(p, sceneOf(clip), clip) ? sem.render : p.gen_mode === 'full' && env.runwayKey() && clip.kind !== 'still' ? sem.video : sem.local;
    await lane.use(async () => {
      if (signal.stopped) return;
      setClip(clipId, { video_status: 'running', video_error: null });
      try { await generateVideo(p, sceneOf(clip), fresh(), q.assets(p.id), signal); }
      catch (e: any) { if (signal.stopped) { setClip(clipId, { video_status: 'pending' }); return; } setClip(clipId, { video_status: 'failed', video_error: e.message }); log(p.id, `영상 실패: ${e.message}`, 'error', clipId); }
    });
  }
}

// 타임라인: 없으면 만들고, 있으면 새 클립을 끼워 넣고 지워진 클립은 뺀다 (사용자가 편집한 순서·트림 보존)
export async function syncTimeline(pid: number): Promise<Timeline> {
  const clips = q.clips(pid).filter(c => c.video_path);
  const secOf = new Map<number, number>();
  for (const c of clips) secOf.set(c.id, (await probeDurationMs(c.video_path!)) / 1000 || 0);
  const existing = q.timeline(pid);
  let tl: Timeline;
  if (!existing) tl = defaultTimeline(clips, c => secOf.get(c.id) || undefined, c => (c as Clip).scene_id, c => (c as Clip).kind);
  else {
    tl = JSON.parse(existing.json);
    const alive = new Set(clips.map(c => c.id));
    tl.items = tl.items.filter(it => alive.has(it.clipId));
    const order = clips.map(c => c.id);
    for (const c of clips) if (!tl.items.some(it => it.clipId === c.id)) {
      // 대본 순서상 바로 앞 클립 뒤에 삽입
      const prevIds = order.slice(0, order.indexOf(c.id));
      const idx = tl.items.reduce((acc, it, i) => prevIds.includes(it.clipId) ? i + 1 : acc, 0);
      tl.items.splice(idx, 0, newItem(c, secOf.get(c.id)));
    }
  }
  saveTimeline(pid, tl);
  return tl;
}
export function saveTimeline(pid: number, tl: Timeline) {
  run(`INSERT INTO timelines (project_id, json, updated_at) VALUES (?,?,datetime('now'))
       ON CONFLICT(project_id) DO UPDATE SET json=excluded.json, updated_at=excluded.updated_at`, pid, JSON.stringify(tl));
}

// ─── 전체 실행 ─────────────────────────────────────────────
export function startRun(pid: number, opts: { restart?: boolean } = {}) {
  if (runs.has(pid)) throw new Error('이미 실행 중입니다');
  const signal = { stopped: false };
  runs.set(pid, signal);
  resetClaudeAbort(pid);
  pipeline(pid, signal, opts).catch(e => {
    if (closing) return;   // 상태를 'running'으로 남겨 다음 시작 때 이어서 한다
    if (e instanceof PauseForAssets) { setProject(pid, { status: 'needs_assets', stage: null, error: null }); return; }
    setProject(pid, { status: signal.stopped ? 'stopped' : 'failed', error: e.message, stage: null });
    log(pid, `파이프라인 중단: ${e.message}`, 'error');
  }).finally(() => runs.delete(pid));
}
const USER_STOP = '중지 요청';
export function stopRun(pid: number) {
  const s = runs.get(pid);
  if (!s) { if (q.project(pid)?.status === 'running') setProject(pid, { status: 'stopped', stage: null }); return; }
  s.stopped = true; setProject(pid, { error: USER_STOP });   // 사용자가 멈춘 것은 서버가 다시 켜져도 이어서 하지 않는다
  abortClaude(pid);
  log(pid, '중지 요청 — 곧 멈춥니다', 'warn');
}
export function shutdownRuns() { closing = true; for (const s of runs.values()) s.stopped = true; }

function resetForRestart(pid: number) {
  for (const c of q.clips(pid)) run('DELETE FROM takes WHERE clip_id=?', c.id);
  run('DELETE FROM clips WHERE project_id=?', pid); run('DELETE FROM scenes WHERE project_id=?', pid);
  run('DELETE FROM timelines WHERE project_id=?', pid);
  setProject(pid, { synopsis: null, plan_json: null, script_md: null, export_path: null, assets_confirmed: 0 });
}

// 기획서가 아직 없으면 만든다 (Claude 기획 → 씬·클립 저장)
async function ensurePlan(pid: number): Promise<Project> {
  let p = q.project(pid)!;
  if (q.scenes(pid).length) return p;
  setProject(pid, { stage: 'plan' });
  const assets = q.assets(pid);
  let plan: Plan;
  if (p.gen_mode === 'offline' || !env.anthropicKey()) {
    if (p.gen_mode !== 'offline') log(pid, 'ANTHROPIC_API_KEY 없음 → 사료 문장으로 기본 대본 구성', 'warn');
    plan = planOffline(p, assets);
  } else {
    plan = (await retry(() => planWithClaude(p, assets), 2, (e, n) => log(pid, `기획서 생성 실패 ${n}회: ${e.message}`, 'warn'))).plan;
  }
  applyPlan(p, plan);
  return q.project(pid)!;
}

// 기획만 먼저 — 씬 나누기와 필요한 이미지 요청까지 하고 멈춘다 (영상 생성 비용은 쓰지 않는다)
export function startPlan(pid: number, opts: { restart?: boolean } = {}) {
  if (runs.has(pid)) throw new Error('이미 실행 중입니다');
  const signal = { stopped: false };
  runs.set(pid, signal);
  resetClaudeAbort(pid);
  (async () => {
    if (opts.restart) resetForRestart(pid);
    setProject(pid, { status: 'running', error: null, finished_at: null, started_at: new Date().toISOString(), stage: 'plan' });
    await ensurePlan(pid);
    if (signal.stopped) throw new Error('사용자가 중지함');
    setProject(pid, { status: 'plan_ready', stage: null, error: null });
    log(pid, '기획 완료 — 씬과 필요한 이미지를 확인하세요');
  })().catch(e => {
    setProject(pid, { status: signal.stopped ? 'stopped' : 'failed', error: e.message, stage: null });
    log(pid, `기획 중단: ${e.message}`, 'error');
  }).finally(() => runs.delete(pid));
}

async function pipeline(pid: number, signal: { stopped: boolean }, opts: { restart?: boolean }) {
  if (opts.restart) resetForRestart(pid);
  const t0 = Date.now();
  setProject(pid, { status: 'running', error: null, finished_at: null, started_at: new Date().toISOString(), ready_ms: null });
  let p = q.project(pid)!;
  log(pid, `파이프라인 시작 (${{ full: '실제 생성', saver: '영상 절약', offline: '오프라인 테스트' }[p.gen_mode] || p.gen_mode} 모드)`);

  p = await ensurePlan(pid);
  if (signal.stopped) throw new Error('사용자가 중지함');

  // 기획이 필요한 이미지를 요청했다면 사용자가 올리거나 건너뛸 때까지 여기서 멈춘다 (생성 비용이 나가기 전)
  if (p.ask_assets && !p.assets_confirmed) {
    const waiting = pendingNeeds(q.scenes(pid));
    if (waiting.length) { log(pid, `필요한 이미지 ${waiting.length}개를 요청했습니다 — 올리거나 건너뛰면 이어서 생성합니다`); throw new PauseForAssets(); }
  }

  setProject(pid, { stage: 'generate' });
  splitForSeedance(p);
  const all = q.clips(pid);
  const chars = all.reduce((a, c) => a + c.text.length, 0);
  log(pid, `클립 ${all.length}개 생성 시작 (내레이션 ${chars}자 ≈ ${(chars / CPS).toFixed(0)}초)`);
  // ① 음성을 먼저 모두 만들어 실제 길이를 알고 ② 시댄스 15~20% 구성을 정한 뒤 ③ 프롬프트·영상을 클립마다 동시에 만든다
  await Promise.all(all.map(c => ttsClip(p, c.id, signal)));
  if (signal.stopped) throw new Error('사용자가 중지함');
  assignKinds(p);
  // 가장 오래 걸리는 것부터 시작: 시댄스(Runway 대기 수 분) → 긴 모션그래픽
  const order = q.clips(pid).filter(c => c.tts_status === 'done')
    .sort((a, b) => Number(b.kind === 'video') - Number(a.kind === 'video') || (b.duration_ms || 0) - (a.duration_ms || 0));
  await Promise.all(order.map(c => processClip(p, c.id, signal)));
  if (signal.stopped) throw new Error('사용자가 중지함');

  setProject(pid, { stage: 'timeline' });
  const tl = await syncTimeline(pid);
  const failed = q.clips(pid).filter(c => c.tts_status === 'failed' || c.prompt_status === 'failed' || c.video_status === 'failed');
  setProject(pid, { ready_ms: Date.now() - t0 });
  log(pid, `에디터 준비 완료 — ${((Date.now() - t0) / 1000).toFixed(1)}초 소요${failed.length ? `, 실패 클립 ${failed.length}개` : ''}`);

  setProject(pid, { stage: 'export' });
  if (tl.items.length) await renderTimeline(pid, tl);
  setProject(pid, { status: failed.length ? 'partial' : 'done', stage: null, finished_at: new Date().toISOString() });
}

// ─── 개별 클립 재생성 (에디터에서 특정 씬만 교체) ──────────────
export function regenerateClip(clipId: number, from: 'tts' | 'prompt' | 'video') {
  const clip = q.clip(clipId); if (!clip) throw new Error('클립 없음');
  if (clipJobs.has(clipId) || runs.has(clip.project_id)) throw new Error('이 클립 또는 프로젝트가 이미 생성 중입니다');
  // 영상만 다시 만드는 경우: 새로 만들지 못하면 돌아갈 영상 (사진 모션 대체본은 제외)
  const good = q.takes(clipId).filter(t => t.source !== 'kenburns');
  const keep = from === 'video' ? good.find(t => t.path === clip.video_path) ?? good.sort((a, b) => b.id - a.id)[0] : undefined;
  const reset: Record<string, any> = { ...RESET.video };
  if (from !== 'video') Object.assign(reset, RESET.prompt);
  if (from === 'tts') Object.assign(reset, RESET.tts);
  if (from === 'prompt') reset.ref_asset_ids = null;
  setClip(clipId, reset as Partial<Clip>);
  clipJobs.add(clipId);
  resetClaudeAbort(clip.project_id);
  const p = q.project(clip.project_id)!;
  log(p.id, `클립 재생성 (${from}부터)`, 'info', clipId);
  processClip(p, clipId, { stopped: false })
    .then(() => {
      const c = q.clip(clipId);
      if (!keep || !c || (c.video_status === 'done' && c.fallback_level !== 3)) return;
      setClip(clipId, { video_path: keep.path, video_status: 'done', fallback_level: keep.fallback_level, video_error: `다시 만들지 못해 기존 영상을 유지했습니다 — ${c.video_error || '영상 모델을 쓸 수 없음'}`.slice(0, 500) });
      log(p.id, '영상 재생성 실패 → 기존 영상 유지', 'warn', clipId);
    })
    .then(() => syncTimeline(p.id))
    .catch(e => log(p.id, `재생성 실패: ${e.message}`, 'error', clipId))
    .finally(() => clipJobs.delete(clipId));
}

// ─── 모션그래픽 코드 직접 수정 → 새 테이크 ──────────────────────
export async function editMotionClip(clipId: number, code: string) {
  const clip = q.clip(clipId); if (!clip) throw new Error('클립 없음');
  if (clipJobs.has(clipId) || runs.has(clip.project_id)) throw new Error('이 클립 또는 프로젝트가 이미 생성 중입니다');
  clipJobs.add(clipId);
  try {
    const p = q.project(clip.project_id)!;
    const { html, out } = await renderEditedMotion(p, q.scene(clip.scene_id), clip, q.assets(p.id), code);
    if (clip.prompt_text) keepPreviousCode(p.id, clipId, clip.prompt_text);
    insert('takes', { clip_id: clipId, path: out, source: 'motion', fallback_level: 0, note: '코드 직접 수정' });
    setClip(clipId, { prompt_text: html, prompt_status: 'done', prompt_issues: '[]', video_path: out, video_status: 'done', video_error: null, fallback_level: 0 });
    await syncTimeline(p.id);
    log(p.id, '모션그래픽 코드를 고쳐 다시 렌더했습니다', 'info', clipId);
  } finally { clipJobs.delete(clipId); }
}

// 서버 재시작 시 'running'으로 남은 상태 정리. 생성 단계에서 끊긴 프로젝트 id를 돌려준다 (resumeInterrupted 로 이어서 실행)
export function recoverInterrupted(): number[] {
  const resume = (db.prepare("SELECT id FROM projects WHERE status='running' AND stage IN ('generate','timeline','export') AND COALESCE(error,'')<>?").all(USER_STOP) as { id: number }[]).map(r => r.id);
  run("UPDATE clips SET tts_status='failed', tts_error='서버 재시작으로 중단' WHERE tts_status='running'");
  run("UPDATE clips SET prompt_status='failed', prompt_error='서버 재시작으로 중단' WHERE prompt_status='running'");
  run("UPDATE clips SET video_status='failed', video_error='서버 재시작으로 중단' WHERE video_status='running'");
  run("UPDATE projects SET status='stopped', stage=NULL, error='서버 재시작으로 중단 — 재개하면 실패 단계만 다시 실행' WHERE status='running'");
  return resume;
}
export function resumeInterrupted(ids: number[]) {
  for (const pid of ids) { log(pid, '서버가 꺼지기 전 작업을 자동으로 이어서 합니다'); startRun(pid); }
}
