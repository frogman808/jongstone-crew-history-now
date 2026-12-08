// 영상·음성·자막 멀티트랙 타임라인
//  - 블록 끌기 = 순서 변경, 양끝 손잡이 = 트림(재생 위치에 자석처럼 붙음), 경계 ◆ = 컷/페이드, 우클릭 = 메뉴
//  - 영상 블록은 첫 장면 썸네일, 음성 블록은 실제 내레이션 파형을 그린다
//  - ⌘/Ctrl + 휠로 커서 위치 기준 확대, 재생 중에는 재생 위치를 따라 스크롤
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { cuesFor, itemDur, layout, maxLineChars, nextTransition, totalDur, TRANSITION_KO, type Timeline, type TimelineItem } from '@shared/timeline';
import type { Clip, Scene } from '../types';
import { useThumb, useWaveform, type Peaks } from './media';

interface Props {
  tl: Timeline; clips: Map<number, Clip>; scenes: Scene[]; videoSec: (it: TimelineItem) => number | undefined; videoUrl: (it: TimelineItem) => string | null;
  w: number; h: number; time: number; pps: number; playing: boolean; selectedId: string | null;
  onSelect: (id: string | null) => void; onSeek: (t: number) => void; onZoom: (pps: number) => void;
  onChange: (tl: Timeline, commit: boolean) => void; onDropClip: (clipId: number, index: number) => void;
  onContext: (item: TimelineItem, x: number, y: number) => void;
}

export const LABEL_W = 72;
const SNAP_PX = 8;
const hue = (n: number) => (n * 47) % 360;

export function TimelineView({ tl, clips, scenes, videoSec, videoUrl, w, h, time, pps, playing, selectedId, onSelect, onSeek, onZoom, onChange, onDropClip, onContext }: Props) {
  const lay = useMemo(() => layout(tl), [tl]);
  const total = totalDur(tl);
  const scroller = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{ id: string; dx: number } | null>(null);
  const [dropX, setDropX] = useState<number | null>(null);
  const [snapped, setSnapped] = useState(false);
  const sceneOf = (it: TimelineItem) => scenes.find(s => s.id === clips.get(it.clipId)?.scene_id);
  const width = Math.max(total * pps + 240, 600);
  const xToTime = (clientX: number) => {
    const r = scroller.current!.getBoundingClientRect();
    return Math.max(0, (clientX - r.left + scroller.current!.scrollLeft - LABEL_W) / pps);
  };
  const indexAt = (t: number, excludeId?: string) => lay.filter(e => e.item.id !== excludeId && (e.start + e.end) / 2 < t).length;

  // ⌘/Ctrl + 휠 확대 — 커서가 가리키던 시간이 확대 뒤에도 같은 자리에 있도록 스크롤을 보정한다
  const anchor = useRef<{ t: number; offset: number } | null>(null);
  useEffect(() => {
    const el = scroller.current!;
    const onWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      const r = el.getBoundingClientRect();
      anchor.current = { t: xToTime(e.clientX), offset: e.clientX - r.left };
      onZoom(Math.max(6, Math.min(200, pps * (e.deltaY < 0 ? 1.15 : 1 / 1.15))));
    };
    el.addEventListener('wheel', onWheel, { passive: false }); return () => el.removeEventListener('wheel', onWheel);
  });   // eslint-disable-line
  useLayoutEffect(() => {
    if (!anchor.current || !scroller.current) return;
    scroller.current.scrollLeft = LABEL_W + anchor.current.t * pps - anchor.current.offset; anchor.current = null;
  }, [pps]);

  // 재생 중에는 재생 위치가 화면 밖으로 나가지 않게 따라간다
  useEffect(() => {
    const el = scroller.current; if (!playing || !el) return;
    const x = LABEL_W + time * pps;
    if (x > el.scrollLeft + el.clientWidth - 80) el.scrollLeft = x - el.clientWidth * 0.25;
    else if (x < el.scrollLeft + LABEL_W) el.scrollLeft = Math.max(0, x - LABEL_W - 40);
  }, [time, playing, pps]);

  // 블록 이동(순서 변경)
  const startMove = (e: React.PointerEvent, it: TimelineItem) => {
    if (e.button !== 0 || (e.target as HTMLElement).dataset.handle) return;
    e.preventDefault(); onSelect(it.id);
    const x0 = e.clientX; let moved = false;
    const move = (ev: PointerEvent) => { const dx = ev.clientX - x0; if (Math.abs(dx) > 4) moved = true; if (moved) setDrag({ id: it.id, dx }); };
    const up = (ev: PointerEvent) => {
      removeEventListener('pointermove', move); removeEventListener('pointerup', up); setDrag(null);
      if (!moved) return;
      const e0 = lay.find(l => l.item.id === it.id)!;
      const center = (e0.start + e0.end) / 2 + (ev.clientX - x0) / pps;
      const items = tl.items.filter(x => x.id !== it.id);
      const idx = lay.filter(l => l.item.id !== it.id && (l.start + l.end) / 2 < center).length;
      items.splice(idx, 0, it);
      if (items.some((x, i) => x.id !== tl.items[i].id)) onChange({ ...tl, items }, true);
    };
    addEventListener('pointermove', move); addEventListener('pointerup', up);
  };

  // 트림(양끝 핸들) — 재생 위치의 영상 프레임에 가까워지면 그 프레임에 붙는다 (Alt로 끄기)
  const startTrim = (e: React.PointerEvent, it: TimelineItem, side: 'in' | 'out') => {
    e.preventDefault(); e.stopPropagation(); onSelect(it.id);
    const x0 = e.clientX, orig = { ...it }, max = videoSec(it) ?? orig.out + 30;
    const entry = lay.find(l => l.item.id === it.id)!;
    const playheadSrc = time >= entry.start && time <= entry.end ? orig.in + (time - entry.start) : null;   // 재생 위치가 가리키는 원본 영상 시간
    let last = tl;
    const move = (ev: PointerEvent) => {
      const d = (ev.clientX - x0) / pps;
      let v = side === 'in' ? orig.in + d : orig.out + d;
      let snap = false;
      if (playheadSrc != null && !ev.altKey && Math.abs(v - playheadSrc) * pps < SNAP_PX) { v = playheadSrc; snap = true; }
      setSnapped(snap);
      const next = side === 'in'
        ? { ...orig, in: +Math.min(Math.max(0, v), orig.out - 0.5).toFixed(2) }
        : { ...orig, out: +Math.max(Math.min(max, v), orig.in + 0.5).toFixed(2) };
      last = { ...tl, items: tl.items.map(x => x.id === it.id ? next : x) };
      onChange(last, false);
    };
    const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); setSnapped(false); onChange(last, true); };
    addEventListener('pointermove', move); addEventListener('pointerup', up);
  };

  const scrub = (e: React.PointerEvent) => {
    onSeek(Math.min(total, xToTime(e.clientX)));
    const move = (ev: PointerEvent) => onSeek(Math.min(total, xToTime(ev.clientX)));
    const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); };
    addEventListener('pointermove', move); addEventListener('pointerup', up);
  };

  const toggleTransition = (it: TimelineItem) => onChange({ ...tl, items: tl.items.map(x => x.id === it.id ? { ...x, transition: nextTransition(x.transition) } : x) }, true);
  const step = pps >= 60 ? 1 : pps >= 25 ? 2 : pps >= 12 ? 5 : 10;
  const ticks = Array.from({ length: Math.ceil((width - LABEL_W) / pps / step) + 1 }, (_, i) => i * step);
  const dropTime = dropX != null ? xToTime(dropX) : null;
  const dropIdx = dropTime != null ? indexAt(dropTime) : null;
  const dropLineT = dropIdx != null ? (dropIdx === 0 ? 0 : lay[dropIdx - 1]?.end ?? total) : null;
  const bgClick = (e: React.PointerEvent) => { if (e.target === e.currentTarget) onSelect(null); };

  return (
    <div className="timeline" ref={scroller}
      onDragOver={e => { if (e.dataTransfer.types.includes('text/clip-id')) { e.preventDefault(); setDropX(e.clientX); } }}
      onDragLeave={() => setDropX(null)}
      onDrop={e => { const id = Number(e.dataTransfer.getData('text/clip-id')); if (id && dropIdx != null) onDropClip(id, dropIdx); setDropX(null); }}>
      <div className="tl-inner" style={{ width }}>
        <div className="tl-ruler" onPointerDown={scrub}>
          <div className="tl-label" />
          {ticks.map(t => <div key={t} className="tick" style={{ left: LABEL_W + t * pps }}><span>{Math.floor(t / 60)}:{String(t % 60).padStart(2, '0')}</span></div>)}
        </div>

        <div className="tl-track tl-video" onPointerDown={bgClick}>
          <div className="tl-label">영상</div>
          {lay.map(({ item: it, start }, i) => {
            const c = clips.get(it.clipId), sc = sceneOf(it), dur = itemDur(it);
            const isDrag = drag?.id === it.id;
            return (
              <VideoBlock key={it.id} it={it} clip={c} url={videoUrl(it)} className={`${selectedId === it.id ? 'sel' : ''} ${isDrag ? 'dragging' : ''} ${c?.busy ? 'busy' : ''}`}
                style={{ left: LABEL_W + start * pps, width: dur * pps, transform: isDrag ? `translateX(${drag!.dx}px)` : undefined, ['--h' as any]: hue(sc?.ord ?? 0) }}
                label={`${String(sc?.ord ?? 0).padStart(2, '0')}-${String(c?.seq ?? 0).padStart(2, '0')}`}
                onPointerDown={e => startMove(e, it)} onContextMenu={e => { e.preventDefault(); onSelect(it.id); onContext(it, e.clientX, e.clientY); }}
                onTrimIn={e => startTrim(e, it, 'in')} onTrimOut={e => startTrim(e, it, 'out')}>
                {i > 0 && <button className={`tl-trans ${it.transition}`} onPointerDown={e => e.stopPropagation()} onClick={() => toggleTransition(it)} title={`${TRANSITION_KO[it.transition]} (클릭: ${TRANSITION_KO[nextTransition(it.transition)]})`}>{it.transition === 'fade' ? '◆' : it.transition === 'zoom' ? '⤢' : '│'}</button>}
              </VideoBlock>
            );
          })}
        </div>

        <div className="tl-track tl-audio" onPointerDown={bgClick}>
          <div className="tl-label">음성</div>
          {lay.map(({ item: it, start }) => {
            const c = clips.get(it.clipId); const off = it.audioOffset || 0, a = Math.max(0, (c?.duration_ms || 0) / 1000 - off), dur = itemDur(it);
            return <AudioBlock key={it.id} it={it} clip={c} sel={selectedId === it.id} cut={a > dur + 0.05} audioLen={a} off={off} dur={dur}
              style={{ left: LABEL_W + start * pps, width: Math.max(2, Math.min(a, dur) * pps) }} onPointerDown={() => onSelect(it.id)} />;
          })}
        </div>

        <div className="tl-track tl-subs" onPointerDown={bgClick}>
          <div className="tl-label">자막</div>
          {lay.flatMap(({ item: it, start }) => {
            const c = clips.get(it.clipId); if (!c) return [];
            return cuesFor(c, it, maxLineChars(w, h)).map((cue, k) => (
              <div key={it.id + k} className={`tl-cue ${selectedId === it.id ? 'sel' : ''} ${tl.settings.burnSubtitles ? '' : 'off'}`}
                style={{ left: LABEL_W + (start + cue.start) * pps, width: Math.max(2, (cue.end - cue.start) * pps - 2) }}
                onPointerDown={() => onSelect(it.id)} title={cue.text}>{cue.text}</div>
            ));
          })}
        </div>

        <div className={`playhead ${snapped ? 'snap' : ''}`} style={{ left: LABEL_W + time * pps }} />
        {dropLineT != null && <div className="drop-line" style={{ left: LABEL_W + dropLineT * pps }} />}
      </div>
    </div>
  );
}

function VideoBlock({ it, clip, url, className, style, label, onPointerDown, onContextMenu, onTrimIn, onTrimOut, children }: {
  it: TimelineItem; clip?: Clip; url: string | null; className: string; style: React.CSSProperties; label: string;
  onPointerDown: (e: React.PointerEvent) => void; onContextMenu: (e: React.MouseEvent) => void;
  onTrimIn: (e: React.PointerEvent) => void; onTrimOut: (e: React.PointerEvent) => void; children?: React.ReactNode;
}) {
  const thumb = useThumb(url);
  return (
    <div className={`tl-block ${className}`} style={style} onPointerDown={onPointerDown} onContextMenu={onContextMenu} title={clip?.text}>
      {thumb && <div className="tl-thumb" style={{ backgroundImage: `url(${thumb})` }} />}
      <div className="handle left" data-handle="1" onPointerDown={onTrimIn} />
      <div className="tl-block-body">
        <b>{label}</b>
        {clip?.fallback_level ? <span className="mini-badge">{clip.fallback_level === 3 ? '사진' : `우회${clip.fallback_level}`}</span> : null}
        {it.audioOffset ? <span className="mini-badge" title={`내레이션을 ${it.audioOffset.toFixed(1)}초 지점부터 이어서 재생`}>이어서</span> : null}
        {it.subtitle != null && <span className="mini-badge" title="자막을 직접 고친 클립">자막 수정</span>}
        {clip?.busy && <i className="spin" />}
        <span className="tl-text">{clip?.text}</span>
      </div>
      <div className="handle right" data-handle="1" onPointerDown={onTrimOut} />
      {children}
    </div>
  );
}

function AudioBlock({ it, clip, sel, cut, audioLen, off, dur, style, onPointerDown }: {
  it: TimelineItem; clip?: Clip; sel: boolean; cut: boolean; audioLen: number; off: number; dur: number; style: React.CSSProperties; onPointerDown: () => void;
}) {
  const peaks = useWaveform(clip?.tts_url);
  return (
    <div className={`tl-audio-block ${sel ? 'sel' : ''} ${cut ? 'cut' : ''}`} style={style} onPointerDown={onPointerDown}
      title={cut ? `내레이션 ${audioLen.toFixed(1)}초가 클립 길이 ${dur.toFixed(1)}초보다 길어 잘립니다` : `내레이션 ${audioLen.toFixed(1)}초 · 볼륨 ${Math.round((it.volume ?? 1) * 100)}%`}>
      <Wave peaks={peaks} width={Math.max(2, Math.round(Number(style.width) || 2))} from={off} len={Math.min(audioLen, dur)} gain={Math.min(1, it.volume ?? 1)} seed={it.clipId} />
    </div>
  );
}

// 실제 음성 파형 (디코딩 전에는 잔잔한 가짜 파형)
function Wave({ peaks, width, from, len, gain, seed }: { peaks: Peaks | null; width: number; from: number; len: number; gain: number; seed: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const cv = ref.current; if (!cv) return;
    const W = width, H = Math.max(8, cv.parentElement!.clientHeight || 28);
    const dpr = Math.min(2, devicePixelRatio || 1);
    cv.width = W * dpr; cv.height = H * dpr; cv.style.width = W + 'px'; cv.style.height = H + 'px';
    const g = cv.getContext('2d')!; g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H);
    g.fillStyle = getComputedStyle(cv).color;
    const bar = 2, gap = 1;
    for (let x = 0; x < W; x += bar + gap) {
      const t = from + (x / W) * len;
      let a: number;
      if (peaks) {
        const i0 = Math.floor((t / peaks.duration) * peaks.peaks.length), i1 = Math.max(i0 + 1, Math.floor(((t + (len / W) * (bar + gap)) / peaks.duration) * peaks.peaks.length));
        a = 0; for (let i = i0; i < i1 && i < peaks.peaks.length; i++) a = Math.max(a, peaks.peaks[i]);
      } else a = 0.2 + Math.abs(Math.sin(seed * 13.7 + x * 0.19) * Math.cos(x * 0.07 + seed)) * 0.4;
      const bh = Math.max(1, a * gain * (H - 4)); g.fillRect(x, (H - bh) / 2, bar, bh);
    }
  }, [peaks, width, from, len, gain, seed]);
  return <canvas ref={ref} className="wave-canvas" />;
}
