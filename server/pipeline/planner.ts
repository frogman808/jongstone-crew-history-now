// 기획서 생성 — 사료 텍스트 + 레퍼런스 사진 → 시놉시스 · 씬 구성표 · 씬별 대본
// 사실 근거: 씬마다 사료에서 그대로 옮긴 문장(facts_used)을 받아 원문에 실제로 있는지 대조한다 (RAG식 환각 점검)
import { loadPatterns, planBlock, retrieve, searchRequest, splitRequest } from './rag.ts';
import path from 'node:path';
import fs from 'node:fs';
import type Anthropic from '@anthropic-ai/sdk';
import { CPS, DATA, ROLES, ROLE_KO, type Role } from '../config.ts';
import { isImage, toVisionJpeg } from '../media.ts';
import type { Asset, Project } from '../db.ts';
import { styleOf, AUDIENCE_KO } from './styles.ts';
import { callJson } from './claude.ts';
import { autoTitle, sentencesOf } from './script.ts';
import { mgStyle, projectMgSlugs } from './lemo/catalog.ts';
import { normalizeNeeds, type RawNeed } from './needs.ts';

export interface PlanScene {
  title: string; summary: string; speaker: string; mode: 'narration' | 'character';
  visual: string; narration: string; asset_ids: number[]; facts_used: string[];
  voice?: string;   // 인물 대사 씬의 목소리 키 (narration 씬은 'none')
  needs?: RawNeed[];   // 이 씬에 더 필요한 이미지 요청 (이미 가진 이미지로 충분하면 빈 배열)
  block?: number;   // 사용자가 지정한 장면 블록 번호 (없으면 0)
  mg_style?: string;   // 이 씬의 모션그래픽 스타일 slug (여러 스타일을 고른 경우 씬마다 다르게)
  render?: 'video' | 'motion';   // 영상 생성(Seedance) 장면인지, 모션그래픽 장면인지 (모션그래픽 스타일을 고른 경우)
  direction_ids?: string[];   // 이 장면의 연출 근거가 된 지식베이스 노트
}
export interface Plan { title: string; synopsis: string; scenes: PlanScene[] }

const SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['title', 'synopsis', 'scenes'],
  properties: {
    title: { type: 'string', description: '영상 제목' },
    synopsis: { type: 'string', description: '전체 줄거리 3~5문장' },
    scenes: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false,
        required: ['title', 'summary', 'speaker', 'mode', 'render', 'mg_style', 'block', 'voice', 'needs', 'visual', 'direction_ids', 'narration', 'asset_ids', 'facts_used'],
        properties: {
          title: { type: 'string', description: '씬 제목 (12자 이내)' },
          needs: {
            type: 'array', description: '이 씬을 만들려면 사용자에게서 더 받아야 하는 이미지. 이미 배정된 이미지로 충분하면 빈 배열',
            items: { type: 'object', additionalProperties: false, required: ['role', 'label', 'why', 'required'], properties: {
              role: { type: 'string', enum: [...ROLES], description: 'person=인물 얼굴·체형, costume=복식, artifact=유물·소품, background=배경 공간, other=그 밖' },
              label: { type: 'string', description: '무엇의 이미지인지 한국어로 구체적으로 (예: 세종 어진 — 얼굴 기준 사진)' },
              why: { type: 'string', description: '왜 필요한지 한 문장 (예: 얼굴이 장면마다 같아야 해서)' },
              required: { type: 'boolean', description: 'true=없으면 결과가 크게 나빠짐(인물 얼굴, 글자가 있는 소품), false=있으면 좋음' },
            } },
          },
          voice: { type: 'string', enum: ['none', 'child_f', 'young_f', 'mid_f', 'child_m', 'young_m', 'mid_m'], description: 'mode=character 씬에서 말하는 인물의 목소리: 어린/젊은/중년 × 여/남. 나이는 그 장면의 인물 나이(어린 시절의 세종이면 child_m). narration 씬은 none' },
          mg_style: { type: 'string', description: '모션그래픽 스타일 slug — 제작 조건에 나온 후보 중에서만. 이 씬의 내용·분위기·시대에 가장 어울리는 것. render=video 씬은 빈 문자열' },
          block: { type: 'integer', description: '연출 요청의 [장면 N] 블록에서 온 씬이면 그 번호 N, 사용자 블록과 무관한 씬이면 0. 블록 하나를 여러 씬으로 나눌 때는 모두 같은 N' },
          summary: { type: 'string', description: '씬에서 전달할 내용 한 문장' },
          speaker: { type: 'string', description: '"내레이터" 또는 말하는 역사 인물 이름' },
          mode: { type: 'string', enum: ['narration', 'character'], description: 'narration=화면 밖 내레이션, character=인물이 화면에서 직접 말함' },
          render: { type: 'string', enum: ['video', 'motion'], description: 'video=AI 영상으로 찍는 재연·분위기·인물 장면, motion=모션그래픽(글자·연도·숫자·사료 인용·사진·연표·설명 장면). 모션그래픽 스타일을 고르지 않았다면 항상 video' },
          visual: { type: 'string', description: '화면에 보일 장면 묘사 (한국어, 시대 고증 포함, 자막·글자 없음)' },
          direction_ids: { type: 'array', items: { type: 'string' }, description: '이 video 장면의 연출 근거로 삼은 연출 노트 id. 노트가 없거나 motion 장면이면 빈 배열' },
          narration: { type: 'string', description: 'TTS로 읽을 대본. 문장부호 포함, 괄호·지문 없음' },
          asset_ids: { type: 'array', items: { type: 'integer' }, description: '이 씬에 쓸 레퍼런스 사진 id' },
          facts_used: { type: 'array', items: { type: 'string' }, description: '근거가 된 사료 문장을 원문 그대로 인용' },
        },
      },
    },
  },
};

const SYSTEM = `당신은 역사 교육 영상의 기획 작가입니다. 사용자가 준 검증된 사료 텍스트와 레퍼런스 사진만으로, AI 영상 생성 파이프라인에 들어갈 기획서를 씁니다.

# 절대 원칙
1. 사실은 사료 텍스트에 있는 것만 씁니다. 연도·이름·숫자·사건을 새로 지어내지 않습니다. 사료에 없는 감정·장면 묘사는 "~했을 것이다"처럼 추정임을 드러내거나 피합니다.
2. 씬마다 facts_used에 근거가 된 사료 문장을 **원문 그대로** 1개 이상 인용합니다 (요약·의역 금지 — 프로그램이 원문과 글자 단위로 대조합니다).
3. narration은 소리 내어 읽을 문장만 씁니다. 괄호, 지문, 화자 표시, 이모지, 영어 약어를 넣지 않습니다. 숫자 연도는 그대로 써도 됩니다(프로그램이 음성 변환 때 한국어로 풀어 읽습니다). 눈으로 읽는 문어체보다 입으로 말하는 구어체("~했어요", "~였습니다" 중 일관되게)로, 오독하기 쉬운 따옴표·별표·특수문자 없이 씁니다.
4. visual은 한 장면(한 컷)으로 찍을 수 있게 구체적으로: 장소, 시간대, 인물의 복식, 소품, 동작. 화면에 글자·자막·간판 문구가 나오면 안 됩니다.
5. 레퍼런스 사진이 주어지면 해당 씬의 asset_ids에 넣고, visual에서 그 사진의 복식·유물·배경을 그대로 따르도록 묘사합니다. 사진에 없는 시대 요소를 임의로 섞지 않습니다.
6. mode=character는 역사 인물이 카메라 앞에서 직접 말하는 장면입니다 (립싱크). 서술 시점이 "인물 1인칭"이면 적극 사용하고, "내레이터"면 인물의 실제 발언이 사료에 있을 때만 씁니다.

# 연출 요청 (사용자가 쓴 '연출 요청'과 이미지 설명이 있으면 최우선)
- 사용자는 뭉뚱그려 말합니다("첫 장면은 수묵화로, 두 번째는 세종이 야근 브이로그처럼 말하고 책을 보여주기"). 장면 수·순서·방식(video/motion)·이미지 배정·대사 문장을 지시하면 **그대로 따르고**, 지시가 없는 부분만 당신이 채웁니다.
- 사용자가 대사 문장을 직접 적었으면 그 문장을 narration에 한 글자도 바꾸지 않고 씁니다(따옴표·괄호 안의 문장 포함). 지어낸 문장으로 바꾸지 않습니다.
- 연출 요청에 [장면 N] 블록 목록이 있으면 블록 하나당 씬 하나로 만들고(블록 내용이 15초를 넘길 때만 같은 block 번호로 나눔) 씬의 block 필드에 N을 넣습니다. 블록에 적힌 방식(모션그래픽/시댄스 영상)·이미지·대사는 그 블록의 씬에만 씁니다. 방식이 "AI가 정함"인 블록만 당신이 판단합니다.
- 이미지 설명(note)에 "첫 장면용", "마지막 장면", "책 소품" 같은 용도가 있으면 해당 씬의 asset_ids에 배정합니다. 한 장면에는 그 장면에 필요한 이미지만 넣습니다(인물 1 + 소품 1 + 배경 1 정도).
- **render 판단**: 사람이 카메라 앞에서 말하거나 움직이는 장면, 소품을 들어 보이는 장면, 분위기 재연 → "video". 글자·연도·숫자·설명 도형·이미지(서예, 문서, 지도, 연표)를 보여 주는 장면 → "motion". 사용자가 방식을 지정하면 그대로. 모션그래픽 스타일이 지정된 경우 영상(video) 장면은 전체의 약 20%이고 나머지는 motion이며, 영상 장면 앞뒤는 가급적 motion 장면이 오게 배치합니다.
- **video 장면의 visual**은 영상 프롬프트의 재료입니다. 샷 종류(핸드헬드 셀카 브이로그, 고정 와이드, 느린 푸시인 등), 인물의 행동을 시간 순서로(말하기 → 눈 비비기 → 책 들어 보이기 → 웃기), 소품이 등장하는 시점, 장소·조명(촛불, 저녁빛)까지 한국어로 구체적으로 씁니다. mode=character이면 그 장면의 narration이 곧 인물이 직접 하는 대사입니다.
- **motion 장면의 visual**은 화면에서 일어날 일을 순서대로: 어떤 이미지가 어떻게 등장하고(번짐, 확대, 이동), 어떤 글자·도형이 그려지는지, 장면 분위기(수묵화, 칠판 분필 등 스타일 이름에 어울리는 재질)를 씁니다.
- 사료 텍스트가 없고 연출 요청만 있으면, 연출 요청과 이미지 설명이 내용의 근거입니다. 새 역사적 사실을 덧붙이지 말고 facts_used는 빈 배열로 둡니다.

- **이미지 요청(needs)**: 이미지 요청 모드가 켜져 있을 때만 씁니다. 씬을 제대로 만들려면 꼭 필요한 이미지만 사용자에게 요청하세요. 이미 올라온 이미지(asset_ids)로 충분한 역할은 요청하지 않습니다. 씬당 최대 3개.
  - video 씬: 인물(얼굴 고정)과 글자·무늬가 있는 소품(책, 현판)은 거의 항상 required=true, 배경은 보통 required=false(없으면 시대에 맞게 만들어 냄).
  - motion 씬: 그 씬의 핵심이 특정 이미지(서예, 문서, 지도, 유물 사진)일 때만 요청. 글자·도형·연표만 그리는 씬은 요청하지 않습니다.
  - label은 사용자가 바로 찾아 올릴 수 있게 구체적으로("세종 어진", "해례본 펼친 면"), why는 한 문장.
  - 같은 이미지가 여러 씬에 필요하면 한 씬에만 요청합니다(나중 씬은 사용자가 같은 이미지를 고르면 됨).
- mode=character 씬은 voice에 말하는 인물의 목소리를 고릅니다(어린/젊은/중년 × 여/남). 사료나 연출 요청에 나이·성별이 있으면 그대로, 없으면 인물에 맞게 정합니다(예: 세종 어진 속 40대 왕 = mid_m). narration 씬은 none.

# 분량 규칙
- 한국어 내레이션은 초당 약 ${CPS}자(공백 포함)로 읽힙니다. 전체 narration 글자 수를 목표 길이 × ${CPS}자 ±10%로 맞춥니다.
- 씬 하나는 10~30초 분량. 영상은 15초 단위 클립으로 자동 분할되므로 문장을 15초(약 ${15 * CPS}자) 안에 끊기게 씁니다.
- 사료·요청이 목표 길이에 담기 어려울 만큼 길면 전부 넣으려 하지 말고 핵심 사건·인물·의미만 추려 요약합니다. 씬마다 길이(글자 수)를 중요도에 따라 배분하고, 합계가 목표 길이에 맞아야 합니다. 버린 내용은 억지로 끼워 넣지 않습니다.
- 도입(호기심 유발) → 전개 → 핵심 사건 → 의미·정리 흐름을 갖춥니다.`;

// 이미지 요청 정리 — 요청 모드가 꺼져 있으면 모두 지우고, 이미 그 역할의 이미지가 배정된 씬에서는 같은 역할 요청을 뺀다
export function finalizeNeeds(plan: Plan, p: Pick<Project, 'ask_assets'>, assets: Pick<Asset, 'id' | 'role'>[]): Plan {
  const roleOf = new Map(assets.map(a => [a.id, a.role]));
  return { ...plan, scenes: plan.scenes.map(s => {
    if (!p.ask_assets) return { ...s, needs: [] };
    const have = new Set((s.asset_ids || []).map(id => roleOf.get(id)));
    return { ...s, needs: (s.needs || []).filter(n => !have.has(n.role as any)) };
  }) };
}

// 제작 조건의 모션그래픽 스타일 줄 — 여러 개를 골랐으면 후보 목록과 배정 규칙을 알려 준다
function mgStyleLine(p: Pick<Project, 'mg_style' | 'mg_styles'>): string {
  const list = projectMgSlugs(p).map(mgStyle).filter(Boolean);
  if (!list.length) return '';
  if (list.length === 1) return `- 모션그래픽 스타일: ${list[0]!.name} (${list[0]!.en}).`;
  return [`- 모션그래픽 스타일 후보 ${list.length}개 (씬마다 mg_style에 아래 slug 중 하나를 배정):`,
    ...list.map(s => `    · ${s!.slug} — ${s!.name} (${s!.en}): ${s!.desc}`),
    '  배정 규칙: 씬의 내용·분위기·시대에 가장 어울리는 스타일을 고릅니다(예: 사료 인용은 문서 느낌, 전쟁·지도는 지도·뉴스릴 느낌). 같은 스타일이 연속 두 씬에 나오지 않게 하고, 후보를 골고루 쓰되 어울리지 않는 것을 억지로 쓰지 않습니다. render=video 씬의 mg_style은 빈 문자열.'].join('\n') + '\n  ';
}

// 스타일 배정 정리 — 후보에 없거나 비었으면 앞 씬과 겹치지 않게 덜 쓴 후보로 채운다
export function assignStyles(plan: Plan, p: Pick<Project, 'mg_style' | 'mg_styles'>): Plan {
  const slugs = projectMgSlugs(p);
  if (!slugs.length) return plan;
  const used = new Map(slugs.map(s => [s, 0]));
  let prev = '';
  const scenes = plan.scenes.map(sc => {
    if (sc.render === 'video' && slugs.length > 1) return { ...sc, mg_style: '' };
    let m = sc.mg_style && used.has(sc.mg_style) && (slugs.length < 2 || sc.mg_style !== prev) ? sc.mg_style : '';
    if (!m) m = [...slugs].filter(s => slugs.length < 2 || s !== prev).sort((a, b) => used.get(a)! - used.get(b)!)[0] || slugs[0];
    used.set(m, used.get(m)! + 1); prev = m;
    return { ...sc, mg_style: m };
  });
  return { ...plan, scenes };
}

// 사용자가 블록으로 지정한 것(방식·이미지 배정)은 AI의 판단보다 우선한다 — 어떤 이미지가 어떤 이야기에 붙는지는 사용자가 정한 대로
export function applyBlocks(plan: Plan, p: Pick<Project, 'notes'>, assets: Pick<Asset, 'id' | 'note'>[]): Plan {
  const modes = new Map<number, 'video' | 'motion'>();
  for (const m of (p.notes || '').matchAll(/^\[장면 (\d+)\] 방식: (모션그래픽|시댄스 영상|AI가 정함)/gm)) if (m[2] !== 'AI가 정함') modes.set(+m[1], m[2] === '모션그래픽' ? 'motion' : 'video');
  const voices = new Map<number, string>();
  for (const m of (p.notes || '').matchAll(/^\[장면 (\d+)\] 방식:[^\n]*?목소리: [^\n|]*?\[(child_f|young_f|mid_f|child_m|young_m|mid_m)\]/gm)) voices.set(+m[1], m[2]);
  const byBlock = new Map<number, number[]>();
  for (const a of assets) { const m = a.note?.match(/^\[장면 (\d+)\]/); if (m) byBlock.set(+m[1], [...(byBlock.get(+m[1]) || []), a.id]); }
  if (!modes.size && !byBlock.size && !voices.size) return plan;
  const pinned = new Set([...byBlock.values()].flat());
  const scenes = plan.scenes.map(s => {
    const n = s.block || 0;
    let ids = (s.asset_ids || []).filter(id => !pinned.has(id));   // 블록에 묶인 이미지는 다른 씬에서 빼고
    if (n && byBlock.has(n)) ids = [...byBlock.get(n)!, ...ids];     // 자기 블록의 이미지를 넣는다
    const render = n && modes.has(n) ? modes.get(n) : s.render;
    const voice = n && voices.has(n) && s.mode === 'character' ? voices.get(n) : s.voice;
    return { ...s, asset_ids: ids, render, voice };
  });
  return { ...plan, scenes };
}

// 영상 장면은 반드시 지식베이스 노트에 근거를 둔다 — 없는 id 는 버리고, 비었으면 그 장면의 요청·묘사로 검색해 채운다
export async function groundDirections(plan: Plan, p: Pick<Project, 'notes' | 'style'>, patterns = loadPatterns()): Promise<Plan> {
  const preset = styleOf(p.style).name, known = new Set(patterns.map(x => x.id)), parts = splitRequest(p.notes || '');
  const scenes: PlanScene[] = [];
  for (const s of plan.scenes) {
    if (s.render === 'motion') { scenes.push({ ...s, direction_ids: [] }); continue; }
    let ids = (s.direction_ids || []).filter(id => known.has(id));
    if (!ids.length) ids = (await retrieve([parts.find(x => x.label === `장면 ${s.block}`)?.text, s.visual].filter(Boolean).join(' '), preset, patterns)).map(h => h.id);
    scenes.push({ ...s, direction_ids: ids });
  }
  return { ...plan, scenes };
}

export async function planRequest(p: Project, assets: Asset[]): Promise<Anthropic.ContentBlockParam[]> {
  const style = styleOf(p.style);
  const sceneCount = Math.min(12, Math.max(2, Math.round(p.target_sec / 20)));
  const content: Anthropic.ContentBlockParam[] = [];
  const visionDir = path.join(DATA, 'vision', String(p.id));
  for (const a of assets.filter(a => isImage(a.mime))) {
    const jpg = await toVisionJpeg(a.path, visionDir);
    content.push({ type: 'text', text: `레퍼런스 id=${a.id} | 역할=${ROLE_KO[a.role as Role] || a.role} | 설명: ${a.note || '(없음)'}` });
    content.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: fs.readFileSync(jpg).toString('base64') } });
  }
  const others = assets.filter(a => !isImage(a.mime));
  // 사용자의 연출 요청으로 연출 노트를 먼저 검색한다 (요청이 없으면 주제로)
  const directions = planBlock(await searchRequest(p.notes?.trim() || p.topic, style.name));
  content.push({
    type: 'text', text: [
      `# 제작 조건`,
      `- 주제: ${p.topic}`,
      `- 목표 길이: ${p.target_sec}초 (narration 전체 약 ${p.target_sec * CPS}자, 씬 ${sceneCount}개 안팎)`,
      `- 시청 대상: ${AUDIENCE_KO[p.audience] || p.audience}`,
      `- 서술 시점: ${p.perspective === 'character' ? '역사 인물 1인칭 (인물이 자기 이야기를 들려줌)' : '내레이터 3인칭'}`,
      `- 스타일 프리셋: ${style.name} — ${style.scriptTone}`,
      mgStyleLine(p) + (mgStyle(p.mg_style) ? ` 영상 생성 모델(Seedance)은 전체 길이의 15~20%만 만들 수 있고 20%는 절대 넘을 수 없습니다. 씬마다 render를 정하세요: video = 인물·복식·공간을 눈앞에 그리는 재연·분위기 장면(도입이나 핵심 장면 1~2곳). render=video 씬과 mode=character 씬의 narration 합계는 ${Math.floor(p.target_sec * 0.2 * CPS)}자를 넘기지 말고, 그런 씬 하나는 ${4 * CPS}~${Math.min(10 * CPS, Math.floor(p.target_sec * 0.2 * CPS))}자로 짧게 씁니다. motion = 나머지 전부(연도·숫자·사료 인용·사진 설명·연표·개념 설명). visual은 render=video면 규칙 4대로(글자 없음), render=motion이면 "화면 구성"으로 씁니다: 큰 글자·연도·사료 인용문·사진 배치와 움직임(글자는 사료 원문에 있는 것만).` : '- render는 모든 씬 video'),
      `- 이미지 요청 모드: ${p.ask_assets ? '켜짐 — 필요한 이미지를 씬별 needs로 요청' : '꺼짐 — needs는 모두 빈 배열'}`,
      p.notes?.trim() ? `- 연출 요청(사용자의 지시 — 최우선으로 따를 것):\n${p.notes.trim()}` : '',
      directions,
      others.length ? `- 사진 외 레퍼런스: ${others.map(a => `id=${a.id} ${a.filename} (${a.note || ROLE_KO[a.role as Role]})`).join(', ')}` : '',
      assets.length ? '' : '- 레퍼런스 사진 없음 — asset_ids는 빈 배열로',
      '',
      `# 사료 텍스트 (사실의 유일한 근거)`,
      p.source_text.trim() || '(사료 텍스트 없음 — 위 연출 요청과 이미지 설명을 근거로 씀)',
    ].filter(l => l !== '').join('\n'),
  });
  return content;
}

export async function planWithClaude(p: Project, assets: Asset[]): Promise<{ plan: Plan; cost: number }> {
  const content = await planRequest(p, assets);
  // 사용자가 [장면 N] 블록을 줬다면 모든 블록이 씬으로 나와야 한다 — 빠지면 한 번 더 요청한다 (가끔 첫 씬만 쓰고 끝내는 응답이 있었다)
  const blockCount = Math.max(0, ...[...(p.notes || '').matchAll(/^\[장면 (\d+)\]/gm)].map(m => +m[1]));
  let data!: Plan, cost = 0;
  for (let attempt = 0; attempt < 2; attempt++) {
    const r = await callJson<Plan>({ system: SYSTEM, content: attempt ? [...content, { type: 'text', text: `\n# 다시 작성\n이전 응답은 장면 블록 ${blockCount}개 중 일부만 씬으로 만들었습니다. [장면 1]부터 [장면 ${blockCount}]까지 모든 블록을 씬으로 만들어 전체 기획서를 다시 쓰세요.` }] : content, schema: SCHEMA, effort: 'high', usage: { projectId: p.id, purpose: 'plan' } });
    data = r.data; cost += r.cost;
    const got = new Set((data.scenes || []).filter(s => s.narration?.trim()).map(s => s.block || 0));
    const missing = Array.from({ length: blockCount }, (_, k) => k + 1).filter(n => !got.has(n));
    if (!missing.length) break;
    if (attempt === 0) continue;
    console.warn(`기획서에서 장면 블록 ${missing.join(', ')} 이(가) 빠졌습니다`);
  }
  const ids = new Set(assets.map(a => a.id));
  data.scenes = data.scenes.filter(s => s.narration?.trim()).map(s => ({ ...s, asset_ids: (s.asset_ids || []).filter(id => ids.has(id)) }));
  if (!data.scenes.length) throw new Error('기획서에 씬이 없습니다');
  return { plan: await groundDirections(assignStyles(finalizeNeeds(applyBlocks(data, p, assets), p, assets), p), p), cost };
}

// 오프라인 모드 — 사료 문장을 그대로 잘라 씬을 만든다 (API 없이 파이프라인 전 과정을 시험하기 위함)
export function planOffline(p: Project, assets: Asset[]): Plan {
  const budget = p.target_sec * CPS;
  const sentences = sentencesOf(p.source_text.replace(/\n{2,}/g, '\n'));
  const picked: string[] = []; let used = 0;
  for (const s of sentences) { if (used + s.length > budget && picked.length) break; picked.push(s); used += s.length + 1; }
  const perScene = Math.max(1, Math.ceil(picked.length / Math.min(12, Math.max(2, Math.round(p.target_sec / 20)))));
  const scenes: PlanScene[] = [];
  const imgs = assets.filter(a => isImage(a.mime));
  for (let i = 0; i < picked.length; i += perScene) {
    const chunk = picked.slice(i, i + perScene);
    const n = scenes.length;
    scenes.push({
      title: autoTitle(chunk[0]), summary: chunk[0], speaker: '내레이터', mode: 'narration',
      visual: chunk.join(' '), narration: chunk.join(' '),
      asset_ids: imgs.length ? [imgs[n % imgs.length].id] : [], facts_used: chunk.slice(0, 1), render: n === 0 ? 'video' : 'motion',
    });
  }
  return assignStyles({ title: p.topic || '역사 영상', synopsis: picked.slice(0, 3).join(' '), scenes }, p);
}

// facts_used 인용문이 사료 원문에 실제로 있는지 (공백·문장부호 무시) 대조
const norm = (s: string) => s.replace(/[\s"'“”‘’「」『』.,·…!?()\[\]~-]/g, '');
export function verifyFacts(source: string, facts: string[]) {
  const src = norm(source);
  return facts.map(quote => {
    const n = norm(quote);
    // 완전 일치가 아니면 앞뒤 절반이라도 원문에 있는지 (조사 차이 허용)
    const verified = !!n && (src.includes(n) || (n.length >= 16 && src.includes(n.slice(0, Math.floor(n.length / 2))) && src.includes(n.slice(Math.floor(n.length / 2)))));
    return { quote, verified };
  });
}
