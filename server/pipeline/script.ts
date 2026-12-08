// 대본 ↔ 씬 ↔ 클립 변환 (순수 함수 — 단위 테스트 대상)
//  1) buildScriptMarkdown: 씬 목록 → "# 씬 01. 제목" 헤더가 들어간 대본
//  2) ensureHeaders: 헤더가 없는 대본에 씬 헤더를 자동 삽입
//  3) parseScript: 헤더 대본 → 씬
//  4) splitIntoClips: 씬 본문 → 15초 이하 클립
import { CPS, CLIP_MAX_SEC, CLIP_MIN_SEC } from '../config.ts';

export interface ParsedScene { title: string; speaker: string; mode: 'narration' | 'character'; text: string }

const HEADER_RX = /^\s*#{1,3}\s*(?:(?:씬|scene)\s*\d{1,3}\s*[.):\-]?\s*)?(.*?)\s*$/i;
const META_RX = /^\s*>\s*(.+)$/;

export function buildScriptMarkdown(scenes: { title: string; speaker?: string; mode?: string; text: string }[]): string {
  return scenes.map((s, i) => [
    `# 씬 ${String(i + 1).padStart(2, '0')}. ${s.title.trim()}`,
    `> 화자: ${s.speaker?.trim() || '내레이터'} | 방식: ${s.mode === 'character' ? '인물 대사' : '내레이션'}`,
    s.text.trim(),
  ].join('\n')).join('\n\n') + '\n';
}

// 헤더가 하나도 없으면 문단을 묶어 씬을 만들고 헤더를 넣는다 (씬당 최대 maxSceneSec 분량)
export function ensureHeaders(text: string, maxSceneSec = 30): string {
  const body = text.replace(/\r/g, '').trim();
  if (!body) return '';
  if (body.split('\n').some(l => /^\s*#{1,3}\s+\S/.test(l))) return body + '\n';
  const paras = body.split(/\n\s*\n/).map(p => p.replace(/\s*\n\s*/g, ' ').trim()).filter(Boolean);
  const maxChars = maxSceneSec * CPS;
  const groups: string[] = []; let buf = '';
  for (const p of paras) {
    if (buf && (buf.length + p.length + 1) > maxChars) { groups.push(buf); buf = p; }
    else buf = buf ? `${buf}\n${p}` : p;
  }
  if (buf) groups.push(buf);
  return buildScriptMarkdown(groups.map(g => ({ title: autoTitle(g), text: g })));
}

export function autoTitle(text: string): string {
  const first = text.split(/[.!?。\n]/)[0].trim();
  const words = first.split(/\s+/).slice(0, 4).join(' ');
  return words.length > 18 ? words.slice(0, 18) + '…' : words || '장면';
}

export function parseScript(md: string): ParsedScene[] {
  const scenes: ParsedScene[] = []; let cur: ParsedScene | null = null;
  for (const raw of md.replace(/\r/g, '').split('\n')) {
    const line = raw.trimEnd();
    if (!line.trim() || /^-{3,}$/.test(line.trim())) continue;
    const h = /^\s*#{1,3}\s+\S/.test(line) ? line.match(HEADER_RX) : null;
    if (h) { cur = { title: (h[1] || `씬 ${scenes.length + 1}`).trim(), speaker: '내레이터', mode: 'narration', text: '' }; scenes.push(cur); continue; }
    if (!cur) { cur = { title: '도입', speaker: '내레이터', mode: 'narration', text: '' }; scenes.push(cur); }
    const meta = line.match(META_RX);
    if (meta && !cur.text) {
      const sp = meta[1].match(/화자\s*[:：]\s*([^|]+)/); if (sp) cur.speaker = sp[1].trim();
      if (/인물\s*대사|character/i.test(meta[1])) cur.mode = 'character';
      continue;
    }
    cur.text = cur.text ? `${cur.text}\n${line.trim()}` : line.trim();
  }
  return scenes.filter(s => s.text.trim());
}

// ─── 15초 고정 분할 ───────────────────────────────────────────
export const MAX_CHARS = Math.round(CLIP_MAX_SEC * CPS);
export const MIN_CHARS = Math.round(CLIP_MIN_SEC * CPS);
// 문장부호가 없는 대본용 종결어미 경계 (해요체·합쇼체·해라체 내레이션 모두)
const ENDING_RX = /((?:습니다|ㅂ니다|니다|세요|어요|아요|해요|예요|이에요|죠|까요|네요|였다|했다|이었다|었다|았다|한다|이다|된다|있다|없다|였죠|했죠|거든요|답니다|랍니다)[!?~]*)\s+/g;

export function sentencesOf(text: string): string[] {
  const out: string[] = [];
  for (const l of text.split('\n').map(x => x.trim()).filter(x => x && !/^\(.*\)$/.test(x))) {
    for (const p of l.match(/[^.!?。]+[.!?。]+["'”’)]*|[^.!?。]+$/g) || [l]) {
      const t = p.trim(); if (!t) continue;
      // 인용문 뒤 '…다."라고 적혀 있다' 처럼 이어지는 조각은 앞 문장에 붙인다
      if (out.length && /^(?:이?라고|라며|하고|고\s|며\s|는\s)/.test(t)) { out[out.length - 1] += t; continue; }
      if (t.length <= MAX_CHARS) { out.push(t); continue; }
      out.push(...t.replace(ENDING_RX, '$1\u0000').split('\u0000').map(x => x.trim()).filter(Boolean));
    }
  }
  return out;
}

function splitLong(s: string): string[] {
  const out: string[] = []; let chunk = '';
  for (const part of s.split(/(?<=,)\s*|(?<=[가-힣A-Za-z0-9])\s+(?=\S)/)) {
    if (chunk && (chunk + ' ' + part).length > MAX_CHARS) { out.push(chunk.trim()); chunk = ''; }
    chunk = chunk ? `${chunk} ${part}` : part;
  }
  if (chunk.trim()) out.push(chunk.trim());
  return out;
}

export function splitIntoClips(text: string): string[] {
  const out: string[] = []; let buf = '';
  for (const s of sentencesOf(text)) {
    const parts = s.length > MAX_CHARS ? splitLong(s) : [s];
    for (const p of parts) {
      const merged = buf ? `${buf} ${p}` : p;
      if (merged.length <= MAX_CHARS) { buf = merged; if (buf.length >= MIN_CHARS) { out.push(buf); buf = ''; } }
      else { if (buf) out.push(buf); buf = p; }
    }
  }
  if (buf) out.push(buf);
  // 너무 짧은 조각(4초 미만)은 이웃과 합칠 수 있으면 합친다 — 합쳐도 15초 이내일 때만
  for (let i = 0; i < out.length && out.length > 1;) {
    if (out[i].length >= CPS * 4) { i++; continue; }
    const fits = (j: number) => j >= 0 && j < out.length && out[j].length + out[i].length + 1 <= MAX_CHARS;
    const j = fits(i - 1) ? i - 1 : fits(i + 1) ? i + 1 : -1;
    if (j < 0) { i++; continue; }
    out[j] = j < i ? `${out[j]} ${out[i]}` : `${out[i]} ${out[j]}`;
    out.splice(i, 1);
  }
  return out;
}

export const estSec = (text: string) => text.length / CPS;
