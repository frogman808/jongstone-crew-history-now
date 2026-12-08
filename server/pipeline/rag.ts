// 연출 노트 검색 (RAG): 사용자의 연출 요청에 맞는 knowledge/patterns/*.md 를 찾아, Claude 가 그 노트를 근거로 기획·프롬프트를 쓰게 한다
//  - 검색 방식: 의미 임베딩(embed.ts) — 파인튜닝한 모델이 있으면 그것, 없으면 원본 + 어댑터(knowledge/adapter.json)
//    모델이 없으면 글자 2-gram TF-IDF 로 대신한다 (RAG=lexical 로 강제)
//  - 검색 대상은 한글 설명(name · when_to_use · mood_tags), 프롬프트에 넣는 것은 영어 snippet
//  - RAG=off 로 끌 수 있다 (적용 전후 비교용)
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from '../config.ts';
import { embed, modelName, tuned } from './embed.ts';

export interface Pattern {
  id: string; category: string; name: string; when_to_use: string; snippet: string;
  preset_tags: string[]; mood_tags: string[]; avoid_with: string[]; source_type: string; source_ref: string;
  note: string;   // 본문의 '## 연출 노트' — Claude 에게 보여 주는 상세 지시
}
export interface Hit extends Pattern { score: number }

export const CATEGORIES = ['camera', 'lighting', 'mood', 'motion', 'style'];
// 이보다 낮으면 관련 없다고 보고 넣지 않는다 (두 방식은 점수 분포가 다르다)
const MIN_LEXICAL = 0.03;
const MIN_SEMANTIC = 0.64;   // 학습 문장의 정답 점수 최솟값(0.65) 바로 아래. 무관한 문장과 점수가 겹쳐 거르는 힘은 약하다

export const patternText = (p: Pattern) => `${p.name}. ${p.when_to_use}. ${p.mood_tags.join(', ')}`;

/** 검색어 벡터에 적용하는 어댑터: q' = normalize(q + U·(Vᵀq)) */
export interface Adapter { u: number[][]; v: number[][] }
export const normalize = (x: number[]) => { const n = Math.hypot(...x) || 1; return x.map(a => a / n); };
export const dot = (a: number[], b: number[]) => a.reduce((s, x, i) => s + x * b[i], 0);
export const adapt = (q: number[], a: Adapter | null) => {
  if (!a) return q;
  const h = a.v.map(col => dot(col, q));
  return normalize(q.map((x, i) => x + h.reduce((s, hk, k) => s + a.u[k][i] * hk, 0)));
};
const ADAPTER = path.join(ROOT, 'knowledge/adapter.json');
// 어댑터는 원본 모델의 벡터로 학습한 것이라 파인튜닝 모델에는 쓰지 않는다
export const loadAdapter = (): Adapter | null => !tuned() && fs.existsSync(ADAPTER) ? JSON.parse(fs.readFileSync(ADAPTER, 'utf8')) : null;

// 예시 장면 문장(eval/train*.json): 패턴 설명 한 줄보다 "이런 장면에 이 연출" 예문과 비교하는 편이 훨씬 잘 맞는다
const EXAMPLES = ['train', 'train_hf'].map(n => path.join(ROOT, `knowledge/eval/${n}.json`));
export function loadExamples(): Map<string, string[]> {
  const out = new Map<string, string[]>();
  if (process.env.RAG_EXAMPLES === 'off') return out;   // 비교용
  for (const f of EXAMPLES) if (fs.existsSync(f)) for (const r of JSON.parse(fs.readFileSync(f, 'utf8'))) out.set(r.expect, [...(out.get(r.expect) || []), r.query]);
  return out;
}

const cache = new Map<string, number[]>();
async function semantic(query: string, patterns: Pattern[], adapter: Adapter | null): Promise<number[] | null> {
  const key = (t: string) => `${modelName()}\n${t}`;
  const examples = loadExamples();
  const texts = patterns.map(p => ['passage: ' + patternText(p), ...(examples.get(p.id) || []).map(q => 'query: ' + q)]);
  const missing = [...new Set(texts.flat().filter(t => !cache.has(key(t))))];
  if (missing.length) {
    const vs = await embed(missing);
    if (!vs) return null;
    missing.forEach((t, i) => cache.set(key(t), vs[i]));
  }
  const q = await embed(['query: ' + query]);
  if (!q) return null;
  const v = adapt(q[0], adapter);
  // 설명과 예문 중 가장 비슷한 3개의 평균 (예문이 없는 새 패턴은 설명만)
  return texts.map(own => { const best = own.map(t => dot(v, cache.get(key(t))!)).sort((a, b) => b - a).slice(0, 3); return best.reduce((s, x) => s + x, 0) / best.length; });
}

const value = (v: string): any => { try { return JSON.parse(v); } catch { return v; } };

export function loadPatterns(dir = path.join(ROOT, 'knowledge/patterns')): Pattern[] {
  if (!fs.existsSync(dir)) return [];
  const out: Pattern[] = [];
  for (const f of (fs.readdirSync(dir, { recursive: true }) as string[]).sort()) {
    if (!f.endsWith('.md') || path.basename(f).startsWith('_')) continue;
    const text = fs.readFileSync(path.join(dir, f), 'utf8');
    const head = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1];
    if (!head) continue;
    const m: any = Object.fromEntries(head.split(/\r?\n/).filter(l => l.includes(':')).map(l => [l.slice(0, l.indexOf(':')).trim(), value(l.slice(l.indexOf(':') + 1).trim())]));
    if (!m.id || !m.snippet) continue;
    const note = /^## 연출 노트\r?\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(text)?.[1].trim() || '';
    out.push({ ...m, note, preset_tags: m.preset_tags || [], mood_tags: m.mood_tags || [], avoid_with: m.avoid_with || [] });
  }
  return out;
}

const grams = (text: string) => {
  const out = new Map<string, number>();
  for (const word of text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean))
    for (let i = 0; i < Math.max(1, word.length - 1); i++) { const g = word.slice(i, i + 2); out.set(g, (out.get(g) || 0) + 1); }
  return out;
};

function lexical(query: string, patterns: Pattern[]): number[] {
  const docs = patterns.map(p => grams(`${p.name} ${p.when_to_use} ${p.mood_tags.join(' ')}`));
  const df = new Map<string, number>();
  for (const d of docs) for (const g of d.keys()) df.set(g, (df.get(g) || 0) + 1);
  const weigh = (m: Map<string, number>) => {
    const w = new Map([...m].map(([g, n]) => [g, (1 + Math.log(n)) * Math.log(1 + patterns.length / (df.get(g) || patterns.length))]));
    const len = Math.hypot(...w.values()) || 1;
    return new Map([...w].map(([g, v]) => [g, v / len]));
  };
  const q = weigh(grams(query));
  return patterns.map((_, i) => [...weigh(docs[i])].reduce((s, [g, v]) => s + v * (q.get(g) || 0), 0));
}

export async function rank(query: string, patterns: Pattern[], adapter = loadAdapter()): Promise<(Hit & { semantic: boolean })[]> {
  const meaning = patterns.length ? await semantic(query, patterns, adapter) : null;
  const scores = meaning ?? lexical(query, patterns);
  return patterns.map((p, i) => ({ ...p, score: scores[i], semantic: !!meaning }))
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
}

/** 카테고리마다 상위 k개 후보 — 기획 단계에서 Claude 가 장면에 맞는 것을 고른다 */
export async function candidates(query: string, preset: string, patterns = loadPatterns(), k = 3): Promise<Hit[]> {
  if (process.env.RAG === 'off') return [];
  const fits = patterns.filter(p => !p.preset_tags.length || p.preset_tags.includes(preset));
  const count = new Map<string, number>();
  return (await rank(query, fits)).filter(h => h.score >= (h.semantic ? tuned()?.min_score ?? MIN_SEMANTIC : MIN_LEXICAL))
    .filter(h => { const n = (count.get(h.category) || 0) + 1; count.set(h.category, n); return n <= k; });
}

/** 카테고리마다 가장 잘 맞는 패턴 1개. 프리셋이 다른 패턴과, 이미 고른 것과 충돌하는(avoid_with) 패턴은 건너뛴다 */
export async function retrieve(query: string, preset: string, patterns = loadPatterns()): Promise<Hit[]> {
  if (process.env.RAG === 'off') return [];
  const fits = patterns.filter(p => !p.preset_tags.length || p.preset_tags.includes(preset));
  const ranked = (await rank(query, fits)).filter(h => h.score >= (h.semantic ? tuned()?.min_score ?? MIN_SEMANTIC : MIN_LEXICAL));
  const chosen: Hit[] = [];
  for (const h of ranked) {
    if (chosen.some(c => c.category === h.category)) continue;
    if (chosen.some(c => c.avoid_with.includes(h.id) || h.avoid_with.includes(c.id))) continue;
    chosen.push(h);
  }
  return chosen.sort((a, b) => CATEGORIES.indexOf(a.category) - CATEGORIES.indexOf(b.category));
}

/** 사용자의 연출 요청을 검색 단위로 나눈다 — [장면 N] 블록이 있으면 블록별, 없으면 문장별 */
export function splitRequest(notes: string): { label: string; text: string }[] {
  const text = (notes || '').trim();
  if (!text) return [];
  const blocks = [...text.matchAll(/^\[장면 (\d+)\]([\s\S]*?)(?=^\[장면 \d+\]|(?![\s\S]))/gm)].map(m => ({ label: `장면 ${m[1]}`, text: m[2].trim() }));
  const parts = blocks.length ? blocks : text.split(/(?<=[.!?。])\s+|\n+/).map((t, i) => ({ label: `요청 ${i + 1}`, text: t.trim() }));
  return parts.filter(p => p.text.length >= 4).slice(0, 12);
}

export interface Search { label: string; text: string; hits: Hit[] }
export async function searchRequest(notes: string, preset: string, patterns = loadPatterns()): Promise<Search[]> {
  const out: Search[] = [];
  for (const part of splitRequest(notes)) out.push({ ...part, hits: await candidates(part.text, preset, patterns) });
  return out;
}

const entry = (h: Pattern) => `### ${h.id} [${h.category}] ${h.name}\n쓰는 상황: ${h.when_to_use}\n${h.note || h.snippet}`;

/** 기획 단계: 요청별 검색 결과와 노트 전문 */
export function planBlock(searches: Search[]): string {
  const notes = [...new Map(searches.flatMap(s => s.hits).map(h => [h.id, h])).values()];
  if (!notes.length) return '';
  return [
    '\n# 연출 노트 (사용자의 연출 요청으로 지식베이스를 검색한 결과)',
    '영상(video) 장면의 연출 — 샷, 카메라 움직임, 조명, 분위기, 동작의 흐름 — 은 당신이 새로 지어내지 말고 아래 노트를 근거로 visual 에 씁니다.',
    '검색 결과는 카테고리마다 잘 맞는 순서의 후보입니다. 장면마다 카테고리당 하나만 고릅니다.',
    '각 video 장면의 direction_ids 에는 실제로 근거로 삼은 노트 id 를 넣습니다. 사용자가 직접 지시한 것은 노트보다 우선합니다. 장면에 맞지 않는 노트는 쓰지 않습니다. motion 장면의 direction_ids 는 빈 배열입니다.',
    '\n## 요청별 검색 결과',
    ...searches.map(s => `- ${s.label} "${s.text.replace(/\s+/g, ' ').slice(0, 80)}" → ${s.hits.map(h => h.id).join(', ') || '(맞는 노트 없음)'}`),
    '\n## 노트',
    ...notes.map(entry),
  ].join('\n');
}

/** 프롬프트 작성 단계: 이 장면에 쓸 노트 전문 */
export function patternBlock(hits: Pattern[]): string {
  if (!hits.length) return '';
  return [
    '\n## 연출 노트 (지식베이스 검색 결과)',
    '카메라 · 렌즈 · 조명 · 분위기 · 동작 타이밍은 아래 노트를 근거로 CAMERA · LIGHTING · ACTION TIMING 등에 이 장면의 인물·장소에 맞게 풀어 쓸 것.',
    '노트와 사용자 요청에 없는 카메라 움직임이나 조명 효과를 새로 만들어 넣지 말 것.',
    '우선순위: 디렉팅 메모·사용자의 연출 요청 > 스타일 제약 > 연출 노트. 고증(복식·장소·소품)은 장면 묘사를 따른다.',
    ...hits.map(entry),
  ].join('\n');
}

/** 한 장면에 쓸 노트: 클립 디렉팅 메모로 새로 찾은 것 > 기획 때 고른 것 > 장면 내용으로 검색 */
export async function sceneNotes(opts: { directing?: string; chosen?: string[]; scene: string; preset: string }, patterns = loadPatterns()): Promise<Pattern[]> {
  if (process.env.RAG === 'off') return [];
  const asked: Pattern[] = opts.directing?.trim() ? await retrieve(opts.directing, opts.preset, patterns) : [];
  let base: Pattern[] = (opts.chosen || []).map(id => patterns.find(p => p.id === id)).filter((p): p is Pattern => !!p);
  if (!base.length) base = await retrieve(opts.scene, opts.preset, patterns);
  const taken = new Set(asked.map(p => p.category));
  return [...asked, ...base.filter(p => !taken.has(p.category))].sort((a, b) => CATEGORIES.indexOf(a.category) - CATEGORIES.indexOf(b.category));
}
