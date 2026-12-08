// 클립별 Seedance 2.5 영상 프롬프트
//  - refPlan: 레퍼런스 사진 → @Image 번호 (인물 → 복식 → 유물 → 배경 → 기타)
//  - buildTemplatePrompt: 스타일별 템플릿 (Claude 실패 시, Runway 폴백 단계에서 사용)
//  - writePromptWithClaude: 연출 패턴 검색(rag.ts) + 규칙 + 체크리스트 검증 + 1회 재시도
//  - checkPrompt: 자동 검증 체크리스트 (자막 금지, 이미지 태깅 규칙 등)
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, ASPECTS, ROLES, ROLE_KO, type Aspect, type Role } from '../config.ts';
import type { Asset, Clip, Project, Scene } from '../db.ts';
import { isImage, isVideo } from '../media.ts';
import { styleOf } from './styles.ts';
import { phraseTimecodes, type Alignment } from './tts.ts';
import { callJson } from './claude.ts';
import { spokenText } from './ttsText.ts';
import { sceneNotes, patternBlock } from './rag.ts';

export const NO_TEXT = 'No captions, no subtitles, no on-screen text or readable lettering of any kind anywhere in frame (including signs, books and steles).';
const MAX_IMAGES = 8;
const fmt = (t: number) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}.${Math.floor((t % 1) * 10)}`;
export const videoSeconds = (clip: Pick<Clip, 'duration_ms'>) => Math.max(4, Math.min(30, Math.ceil(((clip.duration_ms || 10000) + 300) / 1000)));

// 폴백 단계 — 0: 전체 레퍼런스 / 1: 인물 사진 제외(얼굴 모더레이션 우회) / 2: 레퍼런스 없이 텍스트만 / 3: 사진 모션(로컬)
export const FALLBACK_KO = ['전체 레퍼런스', '인물 사진 제외', '텍스트만', '사진 모션(로컬)'];

export interface RefSet { images: Asset[]; videos: Asset[] }
export function clipRefs(clip: Clip, scene: Scene | undefined, assets: Asset[], level = 0): RefSet {
  if (level >= 2) return { images: [], videos: [] };
  const own: number[] = JSON.parse(clip.ref_asset_ids || '[]');
  const sceneIds: number[] = JSON.parse(scene?.asset_ids || '[]');
  const ids = own.length ? own : sceneIds;
  let chosen = ids.map(id => assets.find(a => a.id === id)).filter((a): a is Asset => !!a);
  if (level >= 1) chosen = chosen.filter(a => a.role !== 'person');
  const order = (r: string) => { const i = ROLES.indexOf(r as Role); return i < 0 ? 9 : i; };
  const sorted = [...chosen].sort((a, b) => order(a.role) - order(b.role) || a.id - b.id);
  return { images: sorted.filter(a => isImage(a.mime)).slice(0, MAX_IMAGES), videos: sorted.filter(a => isVideo(a.mime)).slice(0, 3) };
}

function refLinesOf(refs: RefSet) {
  const tagged = [...refs.images.map((a, i) => ({ ...a, tag: `@Image ${i + 1}` })), ...refs.videos.map((a, i) => ({ ...a, tag: `@Video ${i + 1}` }))];
  const by = (r: string) => tagged.filter(a => a.role === r);
  const list = (arr: typeof tagged) => arr.map(a => a.tag).join(', ');
  const notes = (arr: typeof tagged) => { const n = arr.map(a => a.note?.trim()).filter(Boolean); return n.length ? ` (${n.join('; ')})` : ''; };
  const pl = (arr: unknown[], one: string, many: string) => arr.length > 1 ? many : one;
  const ref: string[] = [], cons: string[] = [];
  const person = by('person'), costume = by('costume'), artifact = by('artifact'), bg = by('background');
  if (person.length) {
    ref.push(`${list(person)} ${pl(person, 'fixes', 'fix')} the historical figure's face, build and hairstyle${notes(person)}. Keep the same identity for the full shot.`);
    cons.push(`${list(person)} (40% weight) ${pl(person, 'governs', 'govern')} facial identity — no identity drift, no change of facial proportions`);
  }
  if (costume.length) {
    ref.push(`${list(costume)} ${pl(costume, 'provides', 'provide')} the exact period costume — garment cut, colors, headwear and accessories${notes(costume)}. Reproduce it exactly with no elements from other eras.`);
    cons.push(`${list(costume)} (25% weight) ${pl(costume, 'fixes', 'fix')} the costume`);
  }
  for (const a of artifact) {
    ref.push(`${a.tag} provides the exact artifact design, material and proportions${a.note?.trim() ? ` — ${a.note.trim()}` : ''}; render it at its real-world scale relative to hands and furniture, never oversized.`);
    cons.push(`${a.tag} (20% weight) fixes the artifact's form, material and real scale`);
  }
  if (bg.length) {
    ref.push(`${list(bg)} ${pl(bg, 'provides', 'provide')} the architecture, landscape and set layout${notes(bg)}.`);
    cons.push(`${list(bg)} (15% weight) ${pl(bg, 'governs', 'govern')} the setting`);
  }
  for (const a of by('other')) ref.push(`${a.tag} strictly for ${a.note?.trim() || 'the look shown in this reference'}.`);
  if (!tagged.length) ref.push('No image references — follow the period details described below exactly.');
  return { ref, cons };
}

export function buildTemplatePrompt(p: Project, scene: Scene | undefined, clip: Clip, refs: RefSet, level = 0) {
  const style = styleOf(p.style);
  const dur = videoSeconds(clip);
  const aspect = (ASPECTS[p.aspect as Aspect] ? p.aspect : '16:9');
  const { ref, cons } = refLinesOf(refs);
  const character = scene?.mode === 'character' && level === 0;
  const visual = (scene?.visual || scene?.summary || clip.text).replace(/\s+/g, ' ').trim();
  const personNote = level >= 1 && JSON.parse(scene?.asset_ids || '[]').length ? ` ${style.personFallback}.` : '';
  const directing = clip.directing?.trim() ? ` Director's note: ${clip.directing.trim()}.` : '';
  let shots: string[];
  if (character) {
    const phrases = phraseTimecodes(clip.alignment_json ? JSON.parse(clip.alignment_json) as Alignment : null, 8);
    shots = phrases.length ? phrases.map((ph, i) => `[${fmt(ph.start)}-${fmt(ph.end)}] Mouth shapes "${ph.text}" at an even, unhurried pace — ${['a small nod on the beat', 'one hand opens slightly outward', 'eyes hold steady on camera, slight lean forward', 'hands settle back, calm expression'][i % 4]}.`)
      : [`[0:00.0-${fmt(dur)}] Medium shot, the figure speaks directly to camera with calm, even delivery.`];
  } else {
    const t = [0, dur * 0.4, dur * 0.75, dur].map(fmt);
    shots = [
      `[${t[0]}-${t[1]}] Slow push-in establishing the scene: ${visual}${personNote}`,
      `[${t[1]}-${t[2]}] The camera continues a gentle lateral drift as the main action unfolds naturally, period-accurate details in the foreground.`,
      `[${t[2]}-${t[3]}] The movement eases to a near stop and holds on the key subject, quiet and steady.`,
    ];
  }
  const audio = character
    ? `[Audio] @Audio 1 strictly for the exact spoken line, vocal tone and word-by-word timing: "${clip.text}". Diegetic voice only, no music.`
    : `[Audio] Low period-appropriate ambient sound only (wind, footsteps, cloth, distant birds). No voices, no dialogue. No music.`;
  const prompt_text = `Total: ${dur}s / Single continuous shot / ${aspect} aspect ratio.

Style: ${style.visualStyle}${directing} ${NO_TEXT}

Reference: ${ref.join(' ')}${character ? ' @Audio 1 provides the exact voice and word-by-word speech timing the mouth must follow.' : ''}

${shots.join('\n')}

${audio}

Constraints: ${cons.length ? cons.join('. ') + '. ' : ''}${style.constraints} ${character ? '@Audio 1 strictly governs lip and jaw timing with even pacing — no compression of later phrases, no exaggerated neck tension. ' : ''}Single continuous shot, no cuts, no scene transitions. Realistic physics and natural motion. Despite any dialogue written above, the video must NEVER show captions, subtitles or on-screen text.`;
  const summary = `${dur}초 ${character ? '인물 대사(립싱크)' : '내레이션 장면'} · ${style.name}. ${visual.slice(0, 80)}${visual.length > 80 ? '…' : ''}`;
  return { prompt_text, prompt_summary: summary, asset_ids: [...refs.images, ...refs.videos].map(a => a.id) };
}

// 섹션형 프롬프트(SCENE CONTEXT …) 필수 섹션 — 대사가 있는 클립은 DIALOGUE 가 더 필요하다
const SECTIONS = ['SCENE CONTEXT', 'ACTIVE REFERENCES', 'LOCATION MAP', 'FIRST FRAME AND SPATIAL BLOCKING', 'FORMAT MODE', 'OPTICS', 'CAMERA', 'ACTION TIMING', 'PHYSICS', 'LIGHTING', 'AUDIO', 'POSITIVE CONSTRAINTS'];
export const isSectioned = (text: string) => /^\s*SCENE CONTEXT/m.test(text);
const normQ = (s: string) => s.replace(/\s+/g, ' ').trim();

export function checkPrompt(text: string, refs: RefSet | null, opts: { character?: boolean; dialogue?: string } = {}): string[] {
  if (isSectioned(text)) return checkSectioned(text, refs, opts);
  const issues: string[] = [];
  if (!/^Total:/m.test(text)) issues.push('헤더 라인(Total:) 없음');
  if (!/^Style:/m.test(text)) issues.push('Style 블록 없음');
  if (!/^Reference:/m.test(text)) issues.push('Reference 블록 없음');
  if (!/\[Audio\]/.test(text)) issues.push('[Audio] 블록 없음');
  if (!/^Constraints:/m.test(text)) issues.push('Constraints 블록 없음');
  if (!/\[\d+(?:[.:]\d+)*\s*[-–]/.test(text)) issues.push('타임코드 샷 블록 없음');
  if ((text.match(/no captions|no subtitles|no on-screen text|never show captions/gi) || []).length < 2) issues.push('자막 금지 문구가 2회 미만 (Style·Constraints 양쪽에 필요)');
  if (text.length > 10000) issues.push(`프롬프트 ${text.length}자 — 10,000자 상한 초과`);
  if (/@(Image|Audio|Video)\d/.test(text)) issues.push('태그에 공백이 없음 (@Image1) — "@Image 1" 형식이어야 참조됩니다');
  const imgs = [...new Set([...text.matchAll(/@Image (\d+)/g)].map(m => +m[1]))].sort((a, b) => a - b);
  if (imgs.some((n, i) => n !== i + 1)) issues.push(`@Image 번호가 1부터 연속되지 않음: ${imgs.join(', ')}`);
  if (refs && imgs.length && imgs.at(-1)! > refs.images.length) issues.push(`프롬프트는 @Image ${imgs.at(-1)}까지 쓰는데 선택된 이미지는 ${refs.images.length}장`);
  if (refs && refs.images.length && !imgs.length) issues.push('선택된 레퍼런스 이미지가 있는데 @Image 태그가 없음');
  if (refs && /@Video \d/.test(text) && !refs.videos.length) issues.push('@Video 태그가 있는데 선택된 비디오 자료가 없음');
  if (!opts.character && /@Audio \d/.test(text)) issues.push('내레이션 클립에 @Audio 태그 — 립싱크 클립에만 씁니다');
  if (opts.character && !/@Audio 1/.test(text)) issues.push('인물 대사 클립인데 @Audio 1 태그 없음');
  return issues;
}

function checkSectioned(text: string, refs: RefSet | null, opts: { character?: boolean; dialogue?: string }): string[] {
  const issues: string[] = [];
  for (const h of SECTIONS) if (!new RegExp(`^\\s*${h}\\b`, 'm').test(text)) issues.push(`${h} 섹션 없음`);
  if (opts.character && !/^\s*DIALOGUE\b/m.test(text)) issues.push('대사 클립인데 DIALOGUE 섹션 없음');
  if (!opts.character && /^\s*DIALOGUE\b/m.test(text)) issues.push('내레이션 클립에 DIALOGUE 섹션 — 인물이 말하는 클립에만 씁니다');
  if (!/no captions|no subtitles|text overlays|lettering/i.test(text)) issues.push('자막·글자 금지 문구 없음');
  if (!/NO cuts|no cuts/i.test(text)) issues.push('단일 컷(NO cuts) 명시 없음');
  if (text.length > 10000) issues.push(`프롬프트 ${text.length}자 — 10,000자 상한 초과`);
  if (/@(Image|Audio|Video)\d/.test(text)) issues.push('태그에 공백이 없음 (@Image1) — "@Image 1" 형식이어야 참조됩니다');
  const imgs = [...new Set([...text.matchAll(/@Image (\d+)/g)].map(m => +m[1]))].sort((a, b) => a - b);
  if (imgs.some((n, i) => n !== i + 1)) issues.push(`@Image 번호가 1부터 연속되지 않음: ${imgs.join(', ')}`);
  if (refs && imgs.length && imgs.at(-1)! > refs.images.length) issues.push(`프롬프트는 @Image ${imgs.at(-1)}까지 쓰는데 선택된 이미지는 ${refs.images.length}장`);
  if (refs && refs.images.length && !imgs.length) issues.push('선택된 레퍼런스 이미지가 있는데 @Image 태그가 없음');
  if (opts.character && !/@Audio 1/.test(text)) issues.push('인물 대사 클립인데 @Audio 1 태그 없음');
  if (!opts.character && /@Audio \d/.test(text)) issues.push('내레이션 클립에 @Audio 태그 — 립싱크 클립에만 씁니다');
  if (opts.character && opts.dialogue) {
    // 대사 원문이 따옴표째 DIALOGUE·ACTION TIMING·AUDIO·POSITIVE CONSTRAINTS 에 그대로 들어갔는지 — 바뀐 글자 하나가 입 모양을 바꾼다
    const want = normQ(opts.dialogue), body = normQ(text);
    const n = body.split(`"${want}"`).length - 1;
    if (n < 3) issues.push(`대사 원문이 "${want.slice(0, 30)}…" 그대로 ${n}번만 인용됨 — DIALOGUE·ACTION TIMING·AUDIO·POSITIVE CONSTRAINTS 에 모두 필요 (3회 이상)`);
  }
  return issues;
}

const SCHEMA = {
  type: 'object', additionalProperties: false, required: ['prompt_text', 'summary_ko', 'asset_ids'],
  properties: {
    prompt_text: { type: 'string', description: 'Seedance 2.5 프롬프트 전문 (영어)' },
    summary_ko: { type: 'string', description: '어떤 그림이 나올지 한국어 2문장' },
    asset_ids: { type: 'array', items: { type: 'integer' }, description: '쓸 레퍼런스 id — @Image/@Video 번호 순서와 일치' },
  },
};

const rulesCache: Record<string, string> = {};
// 기본은 섹션형(SCENE CONTEXT …) — PROMPT_FORMAT=legacy 로 예전 Total:/Style: 형식으로 돌릴 수 있다
export const promptFormat = () => (process.env.PROMPT_FORMAT === 'legacy' ? 'legacy' : 'sections');
const rules = () => { const f = promptFormat() === 'legacy' ? 'seedance_history.md' : 'seedance_sections.md'; return rulesCache[f] ||= fs.readFileSync(path.join(ROOT, 'server/pipeline/rules', f), 'utf8'); };

/** Claude 에게 보낼 요청 본문 — 연출 패턴 검색 결과가 여기에 들어간다 */
export async function promptRequest(p: Project, scene: Scene | undefined, clip: Clip, assets: Asset[]) {
  const style = styleOf(p.style);
  const refs = clipRefs(clip, scene, assets);
  const ordered = [...refs.images, ...refs.videos];
  const character = scene?.mode === 'character';
  const phrases = phraseTimecodes(clip.alignment_json ? JSON.parse(clip.alignment_json) as Alignment : null, 8);
  // 연출 노트를 먼저 정한다 — 디렉팅 메모로 새로 찾은 것, 없으면 기획 때 고른 것
  const hits = await sceneNotes({ directing: clip.directing, chosen: JSON.parse(scene?.direction_ids || '[]'), scene: [scene?.title, scene?.visual || scene?.summary, clip.text].filter(Boolean).join(' '), preset: style.name });
  const user = [
    `## 클립`,
    `- 씬: ${scene?.title || '-'} (화자: ${scene?.speaker || '내레이터'})`,
    `- 유형: ${character ? 'character (인물이 직접 말함, 립싱크, @Audio 1 사용)' : 'narration (내레이션 위 장면, 립싱크 없음, @Audio 태그 쓰지 않음)'}`,
    `- 길이: ${videoSeconds(clip)}초 / 화면비: ${p.aspect}`,
    `- 스타일 프리셋: ${style.name}`,
    `  - Style 문장: ${style.visualStyle}`,
    `  - 스타일 제약: ${style.constraints}`,
    `- 씬 장면 묘사(기획서): ${scene?.visual || '-'}`,
    character ? `- 대사 원문(음성에서 실제로 읽히는 말 — 한 글자도 바꾸지 말 것): "${spokenText(clip.text)}"` : `- 이 클립의 내레이션(화면 밖에서 읽힘, 장면의 내용): "${clip.text}"`,
    `- 화면비 표기: ${p.aspect === '9:16' ? 'vertical 9:16' : 'horizontal 16:9'}`,
    character ? `\n## 구절 타임코드 (그대로 사용)\n${phrases.map(ph => `- [${fmt(ph.start)}-${fmt(ph.end)}] "${ph.text}"`).join('\n') || '- (없음 — 전체 한 샷)'}` : '',
    `\n## 사용할 레퍼런스 (이 순서대로 @Image 번호)`,
    ordered.length ? ordered.map((a, i) => `- ${isVideo(a.mime) ? `@Video ${refs.videos.indexOf(a) + 1}` : `@Image ${i + 1}`} = id ${a.id} | 역할 ${ROLE_KO[a.role as Role] || a.role} | 설명: ${a.note || '(없음)'}`).join('\n') : '- (없음)',
    p.notes?.trim() ? `\n## 사용자의 전체 연출 요청 (이 장면에 해당하는 부분만 따를 것)\n${p.notes.trim().slice(0, 1500)}` : '',
    `\n## 디렉팅 메모\n${clip.directing?.trim() || '(없음)'}`,
    patternBlock(hits),
  ].filter(Boolean).join('\n');
  return { user, refs, ordered, character, hits };
}

export async function writePromptWithClaude(p: Project, scene: Scene | undefined, clip: Clip, assets: Asset[]) {
  const { user, ordered, character, hits } = await promptRequest(p, scene, clip, assets);
  let history: any[] | undefined; let last: any = null; let cost = 0;
  for (let attempt = 0; attempt < 2; attempt++) {
    const r = await callJson<{ prompt_text: string; summary_ko: string; asset_ids: number[] }>({
      system: rules(), content: user, history, schema: SCHEMA, effort: 'medium', maxTokens: 16000,
      usage: { projectId: p.id, clipId: clip.id, purpose: 'prompt' },
    });
    cost += r.cost;
    const ids = (r.data.asset_ids || []).filter(id => ordered.some(a => a.id === id));
    const usedRefs: RefSet = { images: ids.map(id => assets.find(a => a.id === id)!).filter(a => isImage(a.mime)), videos: ids.map(id => assets.find(a => a.id === id)!).filter(a => isVideo(a.mime)) };
    const issues = checkPrompt(r.data.prompt_text || '', usedRefs, { character, dialogue: spokenText(clip.text) });
    last = { prompt_text: r.data.prompt_text, prompt_summary: r.data.summary_ko, asset_ids: ids, issues, cost, patterns: hits.map(h => h.name) };
    if (!issues.length) return last;
    // 체크리스트 위반 → 지적을 돌려주고 한 번만 다시
    history = [...r.messages, { role: 'user', content: `체크리스트 위반을 고쳐서 다시 작성하세요:\n${issues.map(i => '- ' + i).join('\n')}` }];
  }
  return last;
}
