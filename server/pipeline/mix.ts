// 영상 구성비 — 시댄스(영상 생성 모델)는 전체 길이의 15~20%(100초당 15~20초)만 만든다. 20%는 넘지 않는 상한이다.
//   나머지는 모션그래픽(스타일을 안 골랐으면 사진 모션). 초는 실제 청구 길이(올림, 최소 4초)로 센다.
//   우선순위: 인물이 직접 말하는(립싱크) 클립 → 기획서가 video 로 표시한 장면 → (15%에 못 미치면) 앞 클립부터.
//   상한 때문에 밀린 인물 대사 클립은 립싱크 없이 모션그래픽(인물 목소리는 유지)이 된다.
import { CPS } from '../config.ts';
import { db, insert, log, q, run, update, type Clip, type Project } from '../db.ts';
import { mgStyle } from './lemo/catalog.ts';
import { videoSeconds } from './prompt.ts';
import { sentencesOf } from './script.ts';

export const MIX = { min: 0.15, max: 0.20 } as const;
const MIN_SHOT = 4, MAX_SHOT = 10;   // 시댄스 한 컷 길이(초) — 4초가 모델의 최소 길이

// dur 실제 길이(초), bill 시댄스로 만들면 청구되는 초, rank 2=립싱크 1=기획서 video 0=그 밖, fixed 이미 영상으로 정해짐, locked 이미 다른 구성으로 정해짐
export interface MixClip { id: number; dur: number; bill: number; rank: 0 | 1 | 2; fixed?: boolean; locked?: boolean }

// 순수 함수 — 영상(Seedance)으로 만들 클립 id 집합
export function pickVideoClips(clips: MixClip[]): Set<number> {
  const total = clips.reduce((a, c) => a + c.dur, 0);
  const picked = new Set<number>();
  let sec = 0;
  const add = (c: MixClip) => { picked.add(c.id); sec += c.bill; };
  const fits = (c: MixClip) => !c.fixed && !c.locked && !picked.has(c.id) && sec + c.bill <= MIX.max * total + 1e-9;
  for (const c of clips.filter(c => c.fixed)) add(c);
  for (const rank of [2, 1]) for (const c of clips.filter(c => c.rank === rank)) if (fits(c)) add(c);
  for (const c of clips.filter(c => c.rank === 0)) if (sec < MIX.min * total && fits(c)) add(c);
  return picked;
}

const estSec = (c: Clip) => (c.duration_ms || 0) / 1000 || c.text.length / CPS;
const billSec = (c: Clip) => videoSeconds({ duration_ms: Math.round(estSec(c) * 1000) });

// 앞 문장들을 maxChars 안에서 떼어낸다. 문장 경계로 나눌 수 없으면 null
export function splitHead(text: string, maxChars: number): [string, string] | null {
  const parts = sentencesOf(text);
  if (parts.length < 2 || parts[0].length > maxChars) return null;
  let n = 1, head = parts[0];
  while (n < parts.length - 1 && head.length + 1 + parts[n].length <= maxChars) head += ' ' + parts[n++];
  return [head, parts.slice(n).join(' ')];
}

// TTS 전에 — 시댄스 후보 클립이 예산보다 길면 앞 문장만 따로 잘라, 상한 안에서 짧은 시댄스 컷을 만들 수 있게 한다
export function splitForSeedance(p: Project) {
  const clips = q.clips(p.id);
  const total = clips.reduce((a, c) => a + estSec(c), 0);
  const budget = Math.floor(MIX.max * total);
  if (budget < MIN_SHOT) return;
  const shot = Math.min(MAX_SHOT, budget);
  const maxChars = Math.floor((shot - 1) * CPS);   // 실제 음성이 추정보다 길어질 여유 1초
  const scenes = new Map(q.scenes(p.id).map(s => [s.id, s]));
  const rankOf = (c: Clip) => { const s = scenes.get(c.scene_id); return s?.mode === 'character' ? 2 : s?.render === 'video' ? 1 : 0; };
  const open = clips.filter(c => !c.kind && c.tts_status !== 'done');
  let cands = [...open.filter(c => rankOf(c) === 2), ...open.filter(c => rankOf(c) === 1)];
  if (!cands.length) cands = open;                  // 기획서에 영상 장면이 없으면 도입부에서
  let planned = clips.filter(c => c.kind === 'video').reduce((a, c) => a + billSec(c), 0);
  for (const c of cands) {
    if (planned >= budget) break;
    if (billSec(c) <= shot) { planned += billSec(c); continue; }
    const cut = splitHead(c.text, maxChars);
    if (!cut) continue;
    const [head, rest] = cut;
    db.exec('BEGIN');
    try {
      run('UPDATE clips SET seq=seq+1 WHERE scene_id=? AND seq>?', c.scene_id, c.seq);
      update('clips', c.id, { text: head });
      insert('clips', { project_id: p.id, scene_id: c.scene_id, seq: c.seq + 1, text: rest, directing: c.directing || '' });
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    planned += videoSeconds({ duration_ms: Math.round(head.length / CPS * 1000) });
  }
}

// kind 가 비어 있는 클립에만 정한다 (이미 정해진 클립은 유지 — 다시 실행해도 같은 구성). TTS 뒤에 불러 실제 길이로 센다
export function assignKinds(p: Project) {
  const clips = q.clips(p.id);
  const open = clips.filter(c => !c.kind);
  if (!open.length) return;
  const other = mgStyle(p.mg_style) ? 'motion' : 'still';   // 'still' = 사진 모션(크레딧 0)
  const scenes = new Map(q.scenes(p.id).map(s => [s.id, s]));
  const mix: MixClip[] = clips.map(c => {
    const sc = scenes.get(c.scene_id);
    return { id: c.id, dur: estSec(c), bill: billSec(c), rank: sc?.mode === 'character' ? 2 : sc?.render === 'video' ? 1 : 0, fixed: c.kind === 'video', locked: !!c.kind && c.kind !== 'video' };
  });
  const picked = pickVideoClips(mix);
  for (const c of open) update('clips', c.id, { kind: picked.has(c.id) ? 'video' : other });

  const total = mix.reduce((a, c) => a + c.dur, 0);
  const sec = mix.filter(c => picked.has(c.id)).reduce((a, c) => a + c.bill, 0);
  const pct = total ? Math.round(sec / total * 100) : 0;
  log(p.id, `시댄스 구성: 전체 ${Math.round(total)}초 중 ${sec}초 (${pct}%, 상한 ${MIX.max * 100}%)${sec < MIX.min * total ? ' — 컷 길이 때문에 15%에 못 미칩니다' : ''}`);
  const demoted = open.filter(c => scenes.get(c.scene_id)?.mode === 'character' && !picked.has(c.id)).length;
  if (demoted) log(p.id, `시댄스 상한 때문에 인물 대사 클립 ${demoted}개는 립싱크 없이 ${other === 'motion' ? '모션그래픽' : '사진 모션'}으로 만듭니다`, 'warn');
}
