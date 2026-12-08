// 코드 모션그래픽 — Lemo-Opuscar 스타일 지침 + HyperFrames 렌더러
//   클립 하나(≤15초)마다 ① Claude가 선택한 스타일(STYLE.md)과 연출 가이드(DIRECTOR.md)를 따라 HyperFrames 구성(HTML+GSAP)을 쓰고
//   ② `hyperframes check`로 검사(오류가 있으면 Claude에게 되돌려 1회 고치게 함) ③ `hyperframes render`로 mp4를 만든다.
//   영상 생성 모델을 쓰지 않으므로 Runway 크레딧은 0이고, 사료 사진은 AI가 다시 그리지 않고 원본 그대로 화면에 올린다.
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import type Anthropic from '@anthropic-ai/sdk';
import { env, DATA, ROOT, ROLE_KO, type Role } from '../config.ts';
import { log, type Asset, type Clip, type Project, type Scene } from '../db.ts';
import { ffmpeg, isImage } from '../media.ts';
import { callJson } from './claude.ts';
import { clipRefs } from './prompt.ts';
import { phraseTimecodes, type Alignment } from './tts.ts';
import { Semaphore } from './semaphore.ts';
import { mgStyle, sceneMgStyle, readDirectorMd, readStyleMd } from './lemo/catalog.ts';

const HF = path.join(ROOT, 'node_modules', '.bin', 'hyperframes');
const GSAP = path.join(ROOT, 'node_modules', 'gsap', 'dist', 'gsap.min.js');
const SIZE: Record<string, { w: number; h: number }> = { '16:9': { w: 1920, h: 1080 }, '9:16': { w: 1080, h: 1920 } };

// 이 클립을 모션그래픽으로 만드는가 — 스타일을 고른 프로젝트에서 구성비(mix.ts)가 정한 kind 를 따른다.
// 아직 kind 가 없으면 인물이 직접 말하는(립싱크) 클립만 영상. 시댄스 상한을 넘은 인물 대사 클립은 kind='motion' 이 된다
export const isMotion = (p: Project, scene?: Scene, clip?: Pick<Clip, 'kind'>) =>
  !!mgStyle(p.mg_style) && (clip?.kind ? clip.kind === 'motion' : scene?.mode !== 'character');
export const motionSeconds = (clip: Pick<Clip, 'duration_ms'>) => Math.max(3, Math.round(((clip.duration_ms || 10000) / 1000 + 0.6) * 10) / 10);

// HyperFrames 검사·렌더는 클립마다 폴더가 따로라 동시에 돌릴 수 있다. Chrome 수·메모리 때문에 개수만 제한한다
const hfSem = new Semaphore(env.mgConcurrency());
const limited = <T>(fn: () => Promise<T>): Promise<T> => hfSem.use(fn);

const stripAnsi = (s: string) => s.replace(/\u001b\[[0-9;]*[A-Za-z]/g, '').replace(/\r/g, '\n');
function runHF(args: string[], cwd: string, timeoutMs: number): Promise<{ ok: boolean; out: string }> {
  return new Promise(resolve => execFile(HF, args, { cwd, timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, NO_COLOR: '1' } },
    (err, stdout, stderr) => resolve({ ok: !err, out: stripAnsi(`${stdout}\n${stderr}`).trim() })));
}

// ─── 작업 폴더 ─────────────────────────────────────────────
const SCAFFOLD_JSON = {
  '$schema': 'https://hyperframes.heygen.com/schema/hyperframes.json',
  registry: 'https://raw.githubusercontent.com/heygen-com/hyperframes/main/registry',
  paths: { blocks: 'compositions', components: 'compositions/components', assets: 'assets' },
  media: { autoProxy: true },
};

interface Photo { id: number; rel: string; role: string; note: string; w: number; h: number; alpha: boolean }

function probeImage(file: string): Promise<{ w: number; h: number; alpha: boolean }> {
  return new Promise(r => execFile('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height,pix_fmt', '-of', 'csv=p=0:s=x', file],
    (err, out) => { const [w, h, fmt] = String(out || '').trim().split('x'); r(err || !+w ? { w: 0, h: 0, alpha: false } : { w: +w, h: +h, alpha: /^(rgba|bgra|argb|abgr|yuva|gbrap|ya)/.test(fmt || '') }); }));
}

// 이 클립에서 쓸 수 있는 사진 — 씬에 지정된 사진, 없으면 프로젝트 사진 앞쪽
function photosFor(clip: Clip, scene: Scene | undefined, assets: Asset[]): Asset[] {
  const refs = clipRefs(clip, scene, assets, 0).images;
  return refs.length ? refs : assets.filter(a => isImage(a.mime)).slice(0, 4);
}

async function prepareDir(p: Project, clip: Clip, scene: Scene | undefined, assets: Asset[]) {
  const dir = path.join(DATA, 'mg', String(p.id), String(clip.id));
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(path.join(dir, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'hyperframes.json'), JSON.stringify(SCAFFOLD_JSON, null, 2));
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ id: `clip-${clip.id}`, name: `${p.title || p.topic} #${clip.id}`, createdAt: new Date().toISOString() }));
  fs.copyFileSync(GSAP, path.join(dir, 'gsap.min.js'));
  const photos: Photo[] = [];
  for (const a of photosFor(clip, scene, assets)) {
    // 투명 배경(누끼) 이미지는 PNG 로 유지해야 한다 — JPEG 로 바꾸면 투명한 곳이 검게 변한다
    const src = await probeImage(a.path);
    const rel = `assets/a${a.id}.${src.alpha ? 'png' : 'jpg'}`;
    const args = ['-y', '-loglevel', 'error', '-i', a.path, '-frames:v', '1', '-vf', "scale='min(2400,iw)':-2", ...(src.alpha ? [] : ['-q:v', '3']), path.join(dir, rel)];
    try { await ffmpeg(args, 60_000); } catch { continue; }
    const { w, h } = await probeImage(path.join(dir, rel));
    photos.push({ id: a.id, rel, role: ROLE_KO[a.role as Role] || a.role, note: a.note || '', w, h, alpha: src.alpha });
  }
  return { dir, photos };
}

// ─── Claude 가 구성을 쓴다 ───────────────────────────────────
const FONT_CSS = `@font-face { font-family: "KR"; src: local("Apple SD Gothic Neo"), local("Noto Sans CJK KR"), local("Noto Sans KR"), local("NanumGothic"); font-weight: 100 900; }
@font-face { font-family: "KRSERIF"; src: local("AppleMyungjo"), local("Noto Serif CJK KR"), local("Noto Serif KR"), local("NanumMyeongjo"); font-weight: 100 900; }
@font-face { font-family: "KRMONO"; src: local("Menlo"), local("Courier New"); font-weight: 100 900; }`;

const CONTRACT = `You write ONE HyperFrames composition (a single index.html) for ONE short clip of a Korean history-education video. The clip is rendered to MP4 by headless Chrome (frame by frame) + FFmpeg; the narration voice and subtitles are added later by the platform.

# HyperFrames contract (all of these are checked by \`hyperframes check\`; errors must be zero)
- File skeleton: <!doctype html><html lang="ko"><head> meta charset + <meta name="viewport" content="width=W, height=H"> + <script src="gsap.min.js"></script> (the local file; NEVER a CDN) + <style>…</style></head><body> root div + <script> timeline </script></body></html>. W×H are given in the request.
- html, body: margin 0, exact width/height W×H px, overflow hidden, an explicit background colour. Use px sizes sized for W×H.
- Root: <div id="root" data-composition-id="main" data-start="0" data-duration="D" data-width="W" data-height="H"> (D = the clip duration in seconds, given).
- Every top-level visual layer inside the root is a timed element: class="clip" data-start="0" data-duration="D" data-track-index="N" and a unique human-readable id (e.g. id="paper-bg"). Put the layers directly under #root (position:absolute; inset:0 or an explicit box). Elements inside a layer are animated by GSAP only; do not give them class="clip".
- One GSAP timeline, paused, registered: \`const tl = gsap.timeline({ paused: true }); … window.__timelines = window.__timelines || {}; window.__timelines["main"] = tl; tl.seek(0);\` The timeline must be at least D seconds long (add \`tl.set({}, {}, D)\` if needed). Only seek-safe animation: GSAP tweens, CSS transforms/opacity/clip-path/filters driven by GSAP. No CSS @keyframes autoplay, no setTimeout/requestAnimationFrame animation, no video/audio elements.
- GSAP rules the checker enforces: (1) animate only transform-type properties (x, y, xPercent, yPercent, scale, scaleX, scaleY, rotation), opacity, visibility, width/height — never left/top/right/bottom/margin (they snap to whole pixels); (2) never put a CSS \`transform\` on an element that GSAP also animates — centre it with margins/flex, or set its start state with gsap.set / tl.fromTo (e.g. xPercent: -50) instead of CSS translate/scale; (3) use each photo <img> once (no two img tags with the same src and timing); (4) keep the DOM shallow: a few top-level layers, each holding plain elements.
- Deterministic: no Math.random (use a tiny seeded function), no Date.now, no fetch/XHR/network, no external URLs of any kind. Do not load other scripts or fonts.
- Fonts (Korean must render): declare exactly these three @font-face blocks and use only these families (plus generic fallbacks):
${FONT_CSS}
  KR = sans/gothic, KRSERIF = serif/myeongjo (documents, newsreel, engraving), KRMONO = terminal/numbers. Ignore any other font names that STYLE.md mentions and map them to these three.
- The first frame (t=0) must already show the background and the main subject (not an empty frame): start tweens slightly after 0 only for secondary elements, or animate from a state that is visible.
- Photos: only the files listed in the request (path relative to index.html, e.g. assets/a12.jpg). They are original historical photographs: show them as they are — crop, scale, pan, zoom, mask, tint or frame them with CSS, but never redraw, restyle into another art style, or add AI-like effects that change the subject. If no photo is listed, build the picture from type, shapes and SVG instead.
- Korean text on screen: write real Korean. Facts (years, names, numbers, quotations) must come only from the request (narration, verified quotations); never invent any. A quotation must be shown exactly as given. Keep each text on screen long enough to read: (Korean characters ÷ 4.5 + other characters ÷ 15 + 1.5) seconds at least. Do not paste the whole narration as a paragraph: the platform burns the spoken subtitles itself, so keep the bottom 18% of the frame free of key content.
- Sync: the narration phrases come with start/end seconds; land each new visual beat (a new word, number, photo, line, camera move) at the start of the phrase it illustrates. A clip tells ONE idea: a clear focal subject at every moment, motion on every beat, and a calm hold at the end.
- Layout safety (the checker measures real boxes at many timestamps; each of these has failed before — design so none can happen):
  (a) Text must fit its box. Never give a text-holding element (badge, seal/stamp, label, chip, circle) a fixed width AND height that is tight. Size it from the text: \`display:inline-flex; align-items:center; justify-content:center; width:max-content; white-space:nowrap; padding:0.45em 0.7em; line-height:1.25; box-sizing:border-box\`. A seal with N Korean characters needs inner width ≥ N × font-size × 1.15 and height ≥ font-size × 1.7 (a 2-character seal at font-size 19px needs ≥ 46×34px of text area PLUS padding — make the circle at least font-size × 3.4 wide). When unsure, make the box larger and the font smaller. Two-line text: height ≥ lines × font-size × 1.4 + padding.
  (b) Nothing may sit between text and the camera: every text layer must have a higher z-index (and track-index) than ALL overlays — mist, fog, vignette, grain, glow, wipes, masks, paper textures, shapes. Overlays go in lower layers or are \`pointer-events:none\` with opacity ≤ 0.6 AND lower z-index than text. Give every layer an explicit z-index. A seal/stamp with its own text inside must not be covered by its own backing element: put the backing in a sibling below, or use the element's own background.
  (c) Text blocks must not overlap each other at the same time: give each its own zone (left/right/top/bottom bands), or fade the previous one fully out (opacity 0 / visibility hidden) before the next fades in.
  (d) Keep everything inside the frame with a 4% margin; text ≥ 2.6% of the frame's short side (≥ 28px at 1080p) and ≤ 12%. A line must be wide enough: Korean width ≈ chars × font-size — if that exceeds the box, shrink the font or allow wrapping (width fixed, \`white-space:normal; word-break:keep-all\`).
  (e) SVG stroke-draw: use \`pathLength="1"\`, \`stroke-dasharray:1 1\` + animate stroke-dashoffset 1 → 0, and keep the path visibility:hidden until its draw tween starts.
  (f) Each top-level layer should stay small (a few elements). Do not put the entire world in one giant layer: split scenery, subject, text, effects into separate top-level layers.
- Reply as JSON { "summary": one Korean sentence describing what the viewer sees, "html": the full index.html }.

# How to use the references below
STYLE.md describes a film style that was originally made with canvas/WebGL engines. Re-create its look and motion grammar inside this single HTML composition with HTML/CSS/SVG/Canvas2D + GSAP: keep every invariant (palette, materials, type logic, motion grammar, sound-free picture, what the style is NOT), and approximate anything that needs 3D or shaders with CSS/SVG tricks. Its demo story, characters and shots are not yours: build the scene from THIS clip's content.
DIRECTOR.md is a general directing guide written for whole films with sound and tooling: use its principles on story, rhythm, camera, composition and reading time; ignore its workflow, tooling, voice, music and file instructions.`;

interface Authored { html: string; summary: string }
const SCHEMA = {
  type: 'object', additionalProperties: false, required: ['summary', 'html'],
  properties: { summary: { type: 'string' }, html: { type: 'string' } },
};

function systemFor(slug: string) {
  return `${CONTRACT}\n\n======== DIRECTOR.md ========\n${readDirectorMd()}\n\n======== STYLE.md (${slug}) ========\n${readStyleMd(slug)}`;
}

function clipContext(p: Project, scene: Scene | undefined, clip: Clip, photos: Photo[], dur: number, dims: { w: number; h: number }, index: number, total: number) {
  let phrases = '';
  try {
    const al: Alignment | null = clip.alignment_json ? JSON.parse(clip.alignment_json) : null;
    phrases = phraseTimecodes(al, 8, 6).map((x, i) => `  ${i + 1}. ${x.start.toFixed(2)}–${x.end.toFixed(2)}s  ${x.text}`).join('\n');
  } catch { /* 타이밍이 없으면 균등 분할 */ }
  const facts: { quote: string; verified: boolean }[] = JSON.parse(scene?.facts_json || '[]');
  return [
    `# Clip ${index}/${total} of the video “${p.title || p.topic}”`,
    `- Composition size: ${dims.w}x${dims.h} (W×H), duration D = ${dur} s, 30 fps. Language: Korean.`,
    `- Audience: ${p.audience}. Topic: ${p.topic}`,
    `- Scene: ${scene?.title || ''} — ${scene?.summary || ''}`,
    scene?.visual ? `- Planned picture (adapt it to the style; remove any "no text" wish: on-screen text is allowed here): ${scene.visual}` : '',
    clip.directing?.trim() ? `- Director's note from the user: ${clip.directing.trim()}` : '',
    '',
    `# Narration of this clip (spoken over the picture, ${((clip.duration_ms || 0) / 1000).toFixed(1)} s)`,
    clip.text,
    phrases ? `\nPhrase timings:\n${phrases}` : '',
    '',
    `# Verified quotations from the source text (show them EXACTLY if you quote)`,
    facts.filter(f => f.verified).map(f => `- ${f.quote}`).join('\n') || '(none)',
    '',
    `# Photos you may use`,
    photos.length ? photos.map(a => `- ${a.rel} (${a.w}x${a.h}, ${a.role}${a.alpha ? ', transparent-background cut-out PNG: place it directly on the scene, no box or frame around it' : ''}${a.note ? `, ${a.note}` : ''})`).join('\n') : '(none — draw with type, shapes and SVG)',
  ].filter(l => l !== '').join('\n');
}

// 화면에 나오는 코드 규칙 위반을 미리 잡는다 (check 전에)
function staticIssues(html: string): string[] {
  const out: string[] = [];
  if (!/<html/i.test(html) || !/data-composition-id\s*=\s*["']main["']/.test(html)) out.push('root element with data-composition-id="main" is missing');
  if (/https?:\/\//i.test(html.replace(/xmlns(:\w+)?="[^"]*"/g, '').replace(/https?:\/\/www\.w3\.org\/\d{4}\/[a-z0-9]+/gi, ''))) out.push('external URL found — everything must be local (no CDN, no network)');
  if (/Math\.random|Date\.now|new Date\(|fetch\(|XMLHttpRequest|requestAnimationFrame|setTimeout|setInterval/.test(html)) out.push('non-deterministic or network code found (Math.random/Date.now/fetch/rAF/timers)');
  if (!/window\.__timelines/.test(html)) out.push('window.__timelines["main"] is not registered');
  return out;
}

function normalize(html: string): string {
  let h = html.trim().replace(/^```(?:html)?\s*/i, '').replace(/```\s*$/, '');
  h = h.replace(/<script[^>]+src=["']https?:\/\/[^"']*gsap[^"']*["'][^>]*><\/script>/gi, '<script src="gsap.min.js"></script>');
  if (!/src=["']gsap\.min\.js["']/.test(h)) h = h.replace(/<\/head>/i, '<script src="gsap.min.js"></script></head>');
  if (!/@font-face[^}]*["']KR["']/.test(h)) h = h.replace(/<\/head>/i, `<style>${FONT_CSS}</style></head>`);
  return h;
}

async function checkDir(dir: string): Promise<{ ok: boolean; out: string }> {
  const r = await runHF(['check'], dir, 180_000);
  // 요약만 남긴다 (오류·경고 줄)
  const keep = r.out.split('\n').filter(l => /✗|⚠|error|Error|fail|Fix:|\[StaticGuard\]/.test(l) && !/0 error\(s\)/.test(l));
  const lines = [...keep.filter(l => /✗|error|fail/i.test(l) && !/Fix:/.test(l)), ...keep.filter(l => /Fix:/.test(l))].slice(0, 16);
  return { ok: r.ok, out: lines.join('\n') || r.out.slice(-1500) };
}

// 실패한 시도는 나중에 원인을 볼 수 있게 남긴다 (data/mg/<프로젝트>/failed/)
function keepAttempt(pid: number, clipId: number, round: number, html: string, problems: string[]) {
  const d = path.join(DATA, 'mg', String(pid), 'failed'); fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, `clip${clipId}_try${round + 1}.html`), html);
  fs.writeFileSync(path.join(d, `clip${clipId}_try${round + 1}.txt`), problems.join('\n'));
}

export interface MotionResult { html: string; summary: string; asset_ids: number[] }

// 구성을 쓰고(필요하면 1회 고치고) 검사까지 통과한 HTML 을 돌려준다
export async function authorComposition(p: Project, scene: Scene | undefined, clip: Clip, assets: Asset[], index: number, total: number): Promise<MotionResult> {
  const style = sceneMgStyle(p, scene) || mgStyle(p.mg_style)!;
  const dims = SIZE[p.aspect] || SIZE['16:9'];
  const dur = motionSeconds(clip);
  const { dir, photos } = await prepareDir(p, clip, scene, assets);
  const content: Anthropic.ContentBlockParam[] = [{ type: 'text', text: clipContext(p, scene, clip, photos, dur, dims, index, total) }];
  const call = (history?: Anthropic.MessageParam[]) => callJson<Authored>({
    system: systemFor(style.slug), content, schema: SCHEMA, effort: 'medium', maxTokens: 24000, history,
    usage: { projectId: p.id, clipId: clip.id, purpose: 'motion' },
  });
  let r = await call();
  let html = normalize(r.data.html), problems: string[] = [];
  for (let round = 0; round < 2; round++) {
    problems = staticIssues(html);
    if (!problems.length) {
      fs.writeFileSync(path.join(dir, 'index.html'), html);
      const c = await limited(() => checkDir(dir));
      if (c.ok) return { html, summary: r.data.summary, asset_ids: photos.map(a => a.id) };
      problems = [c.out];
    }
    keepAttempt(p.id, clip.id, round, html, problems);
    if (round === 1) break;
    log(p.id, `모션그래픽 구성 검사 실패 → Claude가 1회 수정: ${problems.join(' / ').slice(0, 300)}`, 'warn', clip.id);
    r = await call([...r.messages, { role: 'user', content: `The composition failed validation. Fix every problem and return the complete corrected JSON.\n\n${problems.join('\n')}` }]);
    html = normalize(r.data.html);
  }
  log(p.id, `모션그래픽 구성이 검사를 통과하지 못해 기본 템플릿으로 대체: ${problems.join(' / ').slice(0, 900)}`, 'error', clip.id);
  return { ...(await templateComposition(p, scene, clip, assets)), summary: `(기본 템플릿) ${scene?.title || ''}` };
}

// ─── 사용자가 고친 코드 ───────────────────────────────────────
// 서버의 Chrome 이 실행하는 코드라 바깥 주소·로컬 파일·다른 문서를 끌어오는 표현은 받지 않는다
export function userCodeIssues(html: string): string[] {
  const out = staticIssues(html);
  if (/<(iframe|frame|object|embed|base)\b|http-equiv\s*=\s*["']?refresh|\bfile:|\bimport\s*\(|\bWebSocket\b|\bEventSource\b|sendBeacon|\blocation\s*(\.|=)/i.test(html)) out.push('iframe·file:·네트워크·페이지 이동 코드는 쓸 수 없습니다');
  if (/(src|href)\s*=\s*["']\s*(\/|\.\.)|url\(\s*["']?\s*(\/|\.\.)/i.test(html)) out.push('작업 폴더 밖의 경로는 쓸 수 없습니다 (assets/… 와 gsap.min.js 만)');
  return out;
}

export class MotionCodeError extends Error {}

// 고친 코드를 검사 → 렌더한다. 통과하지 못하면 MotionCodeError — 기존 영상은 건드리지 않는다
export async function renderEditedMotion(p: Project, scene: Scene | undefined, clip: Clip, assets: Asset[], code: string) {
  const html = normalize(code);
  const problems = userCodeIssues(html);
  if (problems.length) throw new MotionCodeError(problems.join('\n'));
  const { dir } = await prepareDir(p, clip, scene, assets);
  fs.writeFileSync(path.join(dir, 'index.html'), html);
  const c = await limited(() => checkDir(dir));
  if (!c.ok) throw new MotionCodeError(c.out);
  const out = await renderMotionClip(p, scene, { ...clip, prompt_text: html }, assets);
  return { html, out };
}

// 덮어쓰기 전 코드를 남겨 둔다 (data/mg/<프로젝트>/history/)
export function keepPreviousCode(pid: number, clipId: number, html: string) {
  const d = path.join(DATA, 'mg', String(pid), 'history'); fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, `clip${clipId}_${Date.now()}.html`), html);
}

// ─── 기본 템플릿 (오프라인 모드 · Claude 실패 시) ─────────────────
export async function templateComposition(p: Project, scene: Scene | undefined, clip: Clip, assets: Asset[]): Promise<MotionResult> {
  const dims = SIZE[p.aspect] || SIZE['16:9'];
  const D = motionSeconds(clip);
  const { photos } = await prepareDir(p, clip, scene, assets);
  const photo = photos[(clip.seq - 1) % Math.max(1, photos.length)];
  const wide = dims.w >= dims.h;
  const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
  const title = esc(scene?.title || p.topic || '');
  const sub = esc((scene?.summary || clip.text).slice(0, 90));
  const html = `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=${dims.w}, height=${dims.h}">
<script src="gsap.min.js"></script>
<style>${FONT_CSS}
html,body{margin:0;width:${dims.w}px;height:${dims.h}px;overflow:hidden;background:#14110f;font-family:"KR",sans-serif}
#bg,#photo,#text{position:absolute}
#bg{left:0;top:0;width:${dims.w}px;height:${dims.h}px;background:radial-gradient(ellipse at 30% 20%,#2a221b,#14110f 70%)}
#photo{${wide ? `left:${Math.round(dims.w * 0.52)}px;top:${Math.round(dims.h * 0.14)}px;width:${Math.round(dims.w * 0.4)}px;height:${Math.round(dims.h * 0.66)}px` : `left:${Math.round(dims.w * 0.08)}px;top:${Math.round(dims.h * 0.08)}px;width:${Math.round(dims.w * 0.84)}px;height:${Math.round(dims.h * 0.4)}px`};overflow:hidden;border:3px solid #d9b36c}
#photo img{width:100%;height:100%;object-fit:cover}
#text{${wide ? `left:${Math.round(dims.w * 0.07)}px;top:${Math.round(dims.h * 0.3)}px;width:${Math.round(dims.w * 0.42)}px` : `left:${Math.round(dims.w * 0.08)}px;top:${Math.round(dims.h * 0.55)}px;width:${Math.round(dims.w * 0.84)}px`}}
#title{color:#fff;font-weight:800;font-size:${wide ? 84 : 76}px;line-height:1.15;margin:0 0 28px}
#sub{color:#d9b36c;font-weight:500;font-size:${wide ? 38 : 40}px;line-height:1.45;margin:0}
</style></head><body>
<div id="root" data-composition-id="main" data-start="0" data-duration="${D}" data-width="${dims.w}" data-height="${dims.h}">
<div id="bg" class="clip" data-start="0" data-duration="${D}" data-track-index="0"></div>
${photo ? `<div id="photo" class="clip" data-start="0" data-duration="${D}" data-track-index="1"><img id="photo-img" src="${photo.rel}" alt=""></div>` : ''}
<div id="text" class="clip" data-start="0" data-duration="${D}" data-track-index="2"><h1 id="title">${title}</h1><p id="sub">${sub}</p></div>
</div>
<script>
const tl = gsap.timeline({ paused: true });
tl.from("#title", { opacity: 0, y: 40, duration: 0.8, ease: "power3.out" }, 0.1);
tl.from("#sub", { opacity: 0, y: 24, duration: 0.8, ease: "power3.out" }, 0.7);
${photo ? `tl.fromTo("#photo-img", { scale: 1.0 }, { scale: 1.12, duration: ${D}, ease: "none" }, 0);` : ''}
tl.set({}, {}, ${D});
window.__timelines = window.__timelines || {};
window.__timelines["main"] = tl;
tl.seek(0);
</script></body></html>`;
  return { html, summary: `기본 템플릿 — ${scene?.title || ''}`, asset_ids: photos.map(a => a.id) };
}

// ─── 렌더 ─────────────────────────────────────────────────
export async function renderMotionClip(p: Project, scene: Scene | undefined, clip: Clip, assets: Asset[]): Promise<string> {
  const html = clip.prompt_text?.trim();
  if (!html || !/data-composition-id/.test(html)) throw new Error('모션그래픽 구성(HTML)이 없습니다 — 프롬프트 단계부터 다시 생성하세요');
  const { dir } = await prepareDir(p, clip, scene, assets);
  fs.writeFileSync(path.join(dir, 'index.html'), normalize(html));
  const out = path.join(DATA, 'video', String(p.id), `clip_${clip.id}_mg_${Date.now()}.mp4`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const r = await limited(() => runHF(['render', '--output', out, '--fps', '30', '--quality', 'looks', '--workers', '2', '--quiet'], dir, 10 * 60_000));
  if (!r.ok || !fs.existsSync(out)) throw new Error(`HyperFrames 렌더 실패: ${r.out.slice(-800)}`);
  return out;
}
