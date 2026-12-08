// 타임라인 모델 — 서버(FFmpeg export)와 브라우저(Canvas 프리뷰)가 같은 계산을 쓴다
export interface TimelineItem {
  id: string;
  clipId: number;
  takeId: number | null;      // null이면 클립의 현재 영상
  in: number;                 // 영상 소스 안에서의 시작(초) — 트림
  out: number;                // 영상 소스 안에서의 끝(초)
  transition: 'cut' | 'fade' | 'zoom'; // 이 아이템 앞 경계의 전환 (zoom = 앞 클립은 확대되며 끝나고, 이 클립은 확대된 상태에서 줌아웃으로 시작)
  subtitle: string | null;    // 자막 텍스트 수정본 (null = 내레이션 원문)
  volume: number;             // 내레이션 볼륨 0~2
  audioOffset?: number;       // 내레이션을 TTS 음성의 몇 초 지점부터 재생할지 (클립을 나눈 뒤쪽 조각용, 기본 0)
}
export interface TimelineSettings { burnSubtitles: boolean; subtitleScale: number; fadeSec: number }
export interface Timeline { version: 1; items: TimelineItem[]; settings: TimelineSettings }

export interface ClipLike { id: number; text: string; duration_ms: number | null; alignment_json: string | null; video_path?: string | null }
export interface Cue { start: number; end: number; text: string }

// 줌 전환 — 앞 클립 끝 ZOOM_SEC 동안 1 → ZOOM_MAX 로 확대, 다음 클립 처음 ZOOM_SEC 동안 ZOOM_MAX → 1 로 되돌아온다 (캡컷의 줌 인·아웃과 같은 효과)
export const ZOOM_SEC = 0.5;
export const ZOOM_MAX = 1.25;
// 아이템 안의 local초 시점 확대 배율. zoomIn = 이 아이템이 줌 전환으로 시작, zoomOut = 다음 아이템이 줌 전환으로 시작
export function zoomScale(zoomIn: boolean, zoomOut: boolean, local: number, dur: number): number {
  let z = 1;
  if (zoomIn) z += (ZOOM_MAX - 1) * (1 - Math.min(local / ZOOM_SEC, 1));
  if (zoomOut) z += (ZOOM_MAX - 1) * Math.min(Math.max((local - (dur - ZOOM_SEC)) / ZOOM_SEC, 0), 1);
  return z;
}
// 다음 전환 이름 (클릭할 때마다 컷 → 페이드 → 줌 → 컷)
export const nextTransition = (t: TimelineItem['transition']): TimelineItem['transition'] => t === 'cut' ? 'fade' : t === 'fade' ? 'zoom' : 'cut';
export const TRANSITION_KO = { cut: '컷', fade: '페이드', zoom: '줌' } as const;

export const DEFAULT_SETTINGS: TimelineSettings = { burnSubtitles: true, subtitleScale: 1, fadeSec: 0.4 };
export const itemDur = (it: TimelineItem) => Math.max(0.2, it.out - it.in);
export const uid = () => Math.random().toString(36).slice(2, 10);

export function newItem(clip: ClipLike, videoSec?: number): TimelineItem {
  const audio = (clip.duration_ms || 4000) / 1000;
  const out = Math.min(videoSec ?? Infinity, audio + 0.25);
  return { id: uid(), clipId: clip.id, takeId: null, in: 0, out: +Math.max(1, out).toFixed(2), transition: 'cut', subtitle: null, volume: 1 };
}

// 재생 위치(아이템 시작 기준 at초)에서 아이템을 둘로 나눈다. 뒤쪽 조각은 내레이션을 이어서 재생하도록 audioOffset을 갖는다.
export function splitItem(tl: Timeline, itemId: string, at: number): { tl: Timeline; newId: string } | null {
  const i = tl.items.findIndex(x => x.id === itemId); if (i < 0) return null;
  const it = tl.items[i]; const dur = it.out - it.in;
  if (at < MIN_PIECE || at > dur - MIN_PIECE) return null;
  const cut = +(it.in + at).toFixed(3);
  const first: TimelineItem = { ...it, out: cut };
  const second: TimelineItem = { ...it, id: uid(), in: cut, transition: 'cut', audioOffset: +((it.audioOffset || 0) + at).toFixed(3), subtitle: it.subtitle == null ? null : '' };
  const items = [...tl.items]; items.splice(i, 1, first, second);
  return { tl: { ...tl, items }, newId: second.id };
}
export const MIN_PIECE = 0.5;

// 클립 하나를 타임라인에 한 번 더 놓는다 (복제)
export function duplicateItem(tl: Timeline, itemId: string): { tl: Timeline; newId: string } | null {
  const i = tl.items.findIndex(x => x.id === itemId); if (i < 0) return null;
  const copy = { ...tl.items[i], id: uid() };
  const items = [...tl.items]; items.splice(i + 1, 0, copy);
  return { tl: { ...tl, items }, newId: copy.id };
}

// kindOf 가 있으면 모션그래픽 ↔ 영상(Seedance) 경계는 줌 전환, 같은 종류끼리 씬이 바뀌는 곳은 페이드
export function defaultTimeline(clips: ClipLike[], videoSecOf: (c: ClipLike) => number | undefined, sceneOf: (c: ClipLike) => number, kindOf?: (c: ClipLike) => string | null | undefined): Timeline {
  const items = clips.map((c, i) => {
    const it = newItem(c, videoSecOf(c));
    if (i > 0 && kindOf && kindOf(c) && kindOf(clips[i - 1]) && kindOf(c) !== kindOf(clips[i - 1])) it.transition = 'zoom';
    else if (i > 0 && sceneOf(c) !== sceneOf(clips[i - 1])) it.transition = 'fade';   // 씬이 바뀌는 곳은 페이드
    return it;
  });
  return { version: 1, items, settings: { ...DEFAULT_SETTINGS } };
}

export function layout(tl: Timeline) {
  let t = 0;
  return tl.items.map(it => { const start = t; t += itemDur(it); return { item: it, start, end: t }; });
}
export const totalDur = (tl: Timeline) => tl.items.reduce((a, it) => a + itemDur(it), 0);

// ─── 자막 큐 ────────────────────────────────────────────────
export const maxLineChars = (w: number, h: number) => (w >= h ? 22 : 14);

function chunkText(text: string, maxChars: number): string[] {
  const words = text.replace(/\s+/g, ' ').trim().split(' ');
  const lines: string[] = []; let cur = '';
  for (const w of words) {
    if (cur && (cur + ' ' + w).length > maxChars) { lines.push(cur); cur = w; }
    else cur = cur ? `${cur} ${w}` : w;
    if (/[.!?]$/.test(cur) && cur.length >= maxChars * 0.5) { lines.push(cur); cur = ''; }
  }
  if (cur) lines.push(cur);
  return lines;
}

// 내레이션 원문이면 TTS 문자 타임스탬프로, 수정된 자막이면 글자 수 비례로 시간을 매긴다
export function cuesFor(clip: ClipLike, item: TimelineItem, maxChars: number): Cue[] {
  const dur = itemDur(item);
  const off = item.audioOffset || 0;                                   // 나눈 뒤쪽 조각이면 음성의 중간부터 시작
  const audioDur = Math.min(dur, Math.max(0, (clip.duration_ms || dur * 1000) / 1000 - off));
  const text = (item.subtitle ?? clip.text).trim();
  if (!text) return [];
  const lines = chunkText(text, maxChars);
  let al: { characters: string[]; character_start_times_seconds: number[]; character_end_times_seconds: number[] } | null = null;
  try { al = item.subtitle == null && clip.alignment_json ? JSON.parse(clip.alignment_json) : null; } catch { al = null; }
  const cues: Cue[] = [];
  if (al?.characters?.length) {
    // 원문 글자 위치 → 타임스탬프 인덱스 (공백 정규화 차이를 흡수하기 위해 비공백 글자만 센다)
    const times: { s: number; e: number }[] = [];
    al.characters.forEach((ch, i) => { if (!/\s/.test(ch)) times.push({ s: al!.character_start_times_seconds[i], e: al!.character_end_times_seconds[i] }); });
    let k = 0;
    for (const line of lines) {
      const n = line.replace(/\s/g, '').length;
      const a = times[Math.min(k, times.length - 1)], b = times[Math.min(k + n - 1, times.length - 1)];
      cues.push({ start: a?.s ?? 0, end: b?.e ?? audioDur, text: line });
      k += n;
    }
  } else {
    const total = lines.reduce((a, l) => a + l.length, 0) || 1; let t = 0;
    for (const line of lines) { const d = (line.length / total) * audioDur; cues.push({ start: t, end: t + d, text: line }); t += d; }
  }
  if (off > 0 && item.subtitle == null) {                              // 음성 시간 → 이 조각의 시간으로 옮기고, 이미 지나간 큐는 뺀다
    for (const c of cues) { c.start -= off; c.end -= off; }
    for (let i = cues.length - 1; i >= 0; i--) if (cues[i].end <= 0.05) cues.splice(i, 1);
  }
  // 큐 사이 빈틈 메우기 + 아이템 길이로 자르기
  for (let i = 0; i < cues.length; i++) {
    if (i + 1 < cues.length) cues[i].end = Math.max(cues[i].end, cues[i + 1].start);
    cues[i].start = Math.max(0, Math.min(cues[i].start, dur)); cues[i].end = Math.max(cues[i].start, Math.min(cues[i].end + (i === cues.length - 1 ? 0.3 : 0), dur));
  }
  return cues.filter(c => c.end - c.start > 0.05);
}

// 자막 그리기 — 프리뷰(브라우저 canvas)와 export(@napi-rs/canvas)가 같은 함수를 쓴다
export function drawSubtitle(ctx: any, text: string, w: number, h: number, scale = 1, font = 'sans-serif') {
  const size = Math.round(Math.min(w, h) * 0.058 * scale);
  ctx.save();
  ctx.font = `bold ${size}px ${font}`;
  ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic'; ctx.lineJoin = 'round';
  const y = h - Math.round(h * (w >= h ? 0.08 : 0.16));
  ctx.lineWidth = Math.max(4, size * 0.18); ctx.strokeStyle = 'rgba(0,0,0,0.9)';
  ctx.strokeText(text, w / 2, y);
  ctx.fillStyle = '#ffffff'; ctx.fillText(text, w / 2, y);
  ctx.restore();
}
