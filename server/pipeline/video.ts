// 클립 영상 생성 — Runway Dev API (Seedance 2.5) + 실패 대응 사다리
//   level 0 전체 레퍼런스 → (모더레이션) level 1 인물 사진 제외 → level 2 텍스트만 → level 3 사진 모션(로컬, 크레딧 0)
//   일시적 오류(429·5xx·네트워크·타임아웃)는 같은 단계에서 지수 백오프로 재시도
import fs from 'node:fs';
import path from 'node:path';
import { DATA, ASPECTS, env, type Aspect } from '../config.ts';
import { insert, log, run, setClip, type Asset, type Clip, type Project, type Scene } from '../db.ts';
import { isImage, kenBurns } from '../media.ts';
import { styleOf } from './styles.ts';
import { buildTemplatePrompt, clipRefs, videoSeconds, FALLBACK_KO, type RefSet } from './prompt.ts';
import { isMotion, renderMotionClip } from './motion.ts';

const RW = 'https://api.dev.runwayml.com/v1';
const POLL_MS = Number(process.env.RUNWAY_POLL_MS || 5000);
const headers = () => ({ Authorization: `Bearer ${env.runwayKey()}`, 'X-Runway-Version': env.runwayVersion(), 'content-type': 'application/json' });

export class RunwayError extends Error {
  kind: 'moderation' | 'transient' | 'fatal';
  constructor(msg: string, kind: RunwayError['kind']) { super(msg); this.kind = kind; }
}
const classify = (status: number, text: string): RunwayError['kind'] =>
  /SAFETY|moderat|content.?polic/i.test(text) ? 'moderation' : (status === 429 || status >= 500 || status === 0) ? 'transient' : 'fatal';

async function rwFetch(url: string, init?: RequestInit) {
  let r: Response;
  try { r = await fetch(url, init); } catch (e: any) { throw new RunwayError(`Runway 네트워크 오류: ${e.message}`, 'transient'); }
  if (!r.ok) { const t = await r.text(); throw new RunwayError(`Runway ${r.status}: ${t.slice(0, 400)}`, classify(r.status, t)); }
  return r;
}

export async function runwayOrg() { return (await rwFetch(`${RW}/organization`, { headers: headers() })).json() as Promise<any>; }

async function upload(filePath: string, mime: string): Promise<string> {
  const slot: any = await (await rwFetch(`${RW}/uploads`, { method: 'POST', headers: headers(), body: JSON.stringify({ filename: path.basename(filePath), type: 'ephemeral' }) })).json();
  const form = new FormData();
  for (const [k, v] of Object.entries(slot.fields as Record<string, string>)) form.append(k, v);
  form.append('file', new Blob([fs.readFileSync(filePath)], { type: mime }), path.basename(filePath));
  const put = await fetch(slot.uploadUrl, { method: 'POST', body: form });
  if (put.status !== 204 && !put.ok) throw new RunwayError(`업로드 실패 ${put.status}`, 'transient');
  return slot.runwayUri;
}

async function submitAndWait(p: Project, clip: Clip, prompt: string, refs: RefSet, withAudio: boolean, level: number, signal: { stopped: boolean }): Promise<string> {
  const body: any = {
    model: env.runwayModel(), promptText: prompt.slice(0, 15000),
    ratio: ASPECTS[(p.aspect as Aspect)]?.ratio || '854:480',
    duration: videoSeconds(clip), audio: false,
  };
  if (refs.images.length) body.references = await Promise.all(refs.images.map(a => upload(a.path, a.mime).then(uri => ({ uri }))));
  if (refs.videos.length) body.referenceVideos = await Promise.all(refs.videos.map(a => upload(a.path, a.mime).then(uri => ({ type: 'video', uri }))));
  if (withAudio && clip.tts_path) body.referenceAudio = [{ type: 'audio', uri: await upload(clip.tts_path, 'audio/mpeg') }];
  const task: any = await (await rwFetch(`${RW}/text_to_video`, { method: 'POST', headers: headers(), body: JSON.stringify(body) })).json();
  setClip(clip.id, { runway_task_id: task.id, fallback_level: level });
  run('INSERT INTO video_usage (project_id, clip_id, seconds, task_id, credits) VALUES (?,?,?,?,?)', p.id, clip.id, body.duration, task.id, Math.round(body.duration * env.runwayCreditsPerSec()));
  return waitTask(p, clip, task.id, signal);
}

async function waitTask(p: Project, clip: Clip, taskId: string, signal: { stopped: boolean }): Promise<string> {
  for (let i = 0; i < 240; i++) {                     // 5초 간격, 최대 20분
    await new Promise(r => setTimeout(r, POLL_MS));
    if (signal.stopped) throw new RunwayError('사용자가 중지함', 'fatal');
    let t: any;
    try { t = await (await rwFetch(`${RW}/tasks/${taskId}`, { headers: headers() })).json(); }
    catch (e: any) { if (e.kind === 'transient') continue; throw e; }   // 조회만 실패한 것 — 작업은 계속 돌고 있다
    if (t.status === 'SUCCEEDED') {
      const out = path.join(DATA, 'video', String(p.id), `clip_${clip.id}_${Date.now()}.mp4`);
      fs.mkdirSync(path.dirname(out), { recursive: true });
      const dl = await fetch(t.output[0]);
      if (!dl.ok) throw new RunwayError(`결과 다운로드 실패 ${dl.status}`, 'transient');
      fs.writeFileSync(out, Buffer.from(await dl.arrayBuffer()));
      return out;
    }
    if (t.status === 'FAILED' || t.status === 'CANCELLED') {
      const msg = `${t.failureCode || ''} ${t.failure || '생성 실패'}`.trim();
      throw new RunwayError(`Runway: ${msg}`, /SAFETY|moderat/i.test(msg) ? 'moderation' : /INTERNAL|TIMEOUT|THROTTLE/i.test(msg) ? 'transient' : 'fatal');
    }
  }
  throw new RunwayError('Runway 폴링 시간 초과 (20분)', 'transient');
}

// 사진 모션용 사진 고르기 — 배경 → 유물 → 복식 → 인물 순으로, 클립마다 돌려가며
export function pickStill(clip: Clip, scene: Scene | undefined, assets: Asset[]): string | null {
  const imgs = assets.filter(a => isImage(a.mime));
  if (!imgs.length) return null;
  const ids: number[] = JSON.parse(clip.ref_asset_ids || scene?.asset_ids || '[]');
  const pref = ['background', 'artifact', 'costume', 'person', 'other'];
  const pool = imgs.filter(a => ids.includes(a.id)).sort((a, b) => pref.indexOf(a.role) - pref.indexOf(b.role));
  const list = pool.length ? pool : imgs;
  return list[(clip.seq - 1) % list.length].path;
}

export async function makeKenBurns(p: Project, scene: Scene | undefined, clip: Clip, assets: Asset[]) {
  const { w, h } = ASPECTS[(p.aspect as Aspect)] || ASPECTS['16:9'];
  const out = path.join(DATA, 'video', String(p.id), `clip_${clip.id}_kb_${Date.now()}.mp4`);
  await kenBurns({ image: pickStill(clip, scene, assets), out, sec: videoSeconds(clip), w, h, tint: styleOf(p.style).kenBurnsTint, seed: clip.id });
  return out;
}

export async function generateVideo(p: Project, scene: Scene | undefined, clip: Clip, assets: Asset[], signal: { stopped: boolean }) {
  const save = (file: string, source: string, level: number, note?: string) => {
    insert('takes', { clip_id: clip.id, path: file, source, fallback_level: level, note: note || null });
    setClip(clip.id, { video_path: file, video_status: 'done', video_error: null, fallback_level: level });
  };
  if (clip.kind === 'still') {   // 모션그래픽 없이 시댄스 상한(15~20%)을 넘는 클립
    save(await makeKenBurns(p, scene, clip, assets), 'kenburns', 3, '시댄스 비율 상한 — 사진 모션');
    return;
  }
  // 모션그래픽 스타일을 고른 프로젝트 — 영상 모델 없이 HyperFrames 로 렌더한다 (실패하면 사진 모션)
  if (isMotion(p, scene, clip)) {
    try { save(await renderMotionClip(p, scene, clip, assets), 'motion', 0); }
    catch (e: any) {
      if (signal.stopped) throw e;
      log(p.id, `모션그래픽 렌더 실패 → 사진 모션으로 대체: ${e.message}`, 'error', clip.id);
      save(await makeKenBurns(p, scene, clip, assets), 'kenburns', 3, e.message.slice(0, 1500));
      setClip(clip.id, { video_error: e.message.slice(0, 500) });
    }
    return;
  }
  if (p.gen_mode !== 'full' || !env.runwayKey()) {
    save(await makeKenBurns(p, scene, clip, assets), 'kenburns', 3, p.gen_mode === 'full' ? 'RUNWAY_API_KEY 없음' : `${p.gen_mode} 모드`);
    return;
  }
  // 서버가 꺼지기 전에 이미 요청한 작업이 있으면 결과부터 받아온다 (같은 컷에 크레딧을 두 번 쓰지 않는다)
  if (clip.runway_task_id && !clip.video_path) {
    try {
      save(await waitTask(p, clip, clip.runway_task_id, signal), 'runway', clip.fallback_level ?? 0);
      log(p.id, '이전에 요청한 시댄스 결과를 받아왔습니다 (추가 크레딧 없음)', 'info', clip.id);
      return;
    } catch (e: any) {
      if (signal.stopped || !(e instanceof RunwayError) || e.kind === 'transient') throw e;
      log(p.id, `이전 시댄스 작업을 쓸 수 없어 다시 요청합니다: ${e.message}`, 'warn', clip.id);
      setClip(clip.id, { runway_task_id: null });
    }
  }
  const errors: string[] = [];
  for (let level = clip.fallback_level && clip.fallback_level < 3 ? clip.fallback_level : 0; level <= 2; level++) {
    const refs = clipRefs(clip, scene, assets, level);
    // 인물 사진이 원래 없으면 '인물 제외' 단계는 0단계와 같으므로 건너뛴다
    if (level === 1 && !clipRefs(clip, scene, assets, 0).images.some(a => a.role === 'person')) continue;
    // level 0은 검증된 프롬프트, 이후 단계는 줄어든 레퍼런스에 맞춰 번호를 다시 매긴 템플릿 프롬프트
    const prompt = level === 0 && clip.prompt_text ? clip.prompt_text : buildTemplatePrompt(p, scene, clip, refs, level).prompt_text;
    for (let attempt = 0; attempt < 3; attempt++) {
      if (signal.stopped) throw new Error('사용자가 중지함');
      try {
        const file = await submitAndWait(p, clip, prompt, refs, level === 0 && scene?.mode === 'character', level, signal);
        save(file, 'runway', level);
        if (level > 0) log(p.id, `영상 생성 성공 (우회 단계: ${FALLBACK_KO[level]})`, 'warn', clip.id);
        return;
      } catch (e: any) {
        const kind: string = e instanceof RunwayError ? e.kind : 'fatal';
        errors.push(`[${FALLBACK_KO[level]}] ${e.message}`);
        log(p.id, `Runway 실패 (${FALLBACK_KO[level]}, ${kind}): ${e.message}`, 'warn', clip.id);
        if (e.message === '사용자가 중지함') throw e;
        if (kind === 'transient' && attempt < 2) { await new Promise(r => setTimeout(r, Math.min(POLL_MS, 4000) * 2 ** attempt)); continue; }
        break;   // 모더레이션·치명 오류 → 다음 우회 단계
      }
    }
  }
  // 모든 단계 실패 → 사진 모션으로 대체해 영상은 끝까지 만든다 (에디터에서 교체 가능)
  save(await makeKenBurns(p, scene, clip, assets), 'kenburns', 3, errors.join('\n').slice(0, 1500));
  setClip(clip.id, { video_error: errors.at(-1) || null });
  log(p.id, 'Runway 전 단계 실패 → 사진 모션으로 대체', 'error', clip.id);
}
