// 브라우저 실시간 프리뷰 — 숨긴 <video>/<audio>를 타임라인 시간에 맞춰 돌리고 Canvas에 합성 (페이드·자막 포함)
import { useEffect, useMemo, useRef } from 'react';
import { cuesFor, drawSubtitle, layout, maxLineChars, totalDur, zoomScale, type Cue, type Timeline } from '@shared/timeline';
import type { Clip } from '../types';

export const PREVIEW_FONT = '"Apple SD Gothic Neo", "Noto Sans KR", "Malgun Gothic", sans-serif';

interface Props {
  tl: Timeline; clips: Map<number, Clip>; videoUrlOf: (clipId: number, takeId: number | null) => string | null;
  w: number; h: number; time: number; playing: boolean;
  onTime: (t: number) => void; onEnd: () => void;
}

export function Preview({ tl, clips, videoUrlOf, w, h, time, playing, onTime, onEnd }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const videos = useRef(new Map<string, HTMLVideoElement>());
  const audios = useRef(new Map<string, HTMLAudioElement>());
  const lay = useMemo(() => layout(tl), [tl]);
  const total = useMemo(() => totalDur(tl), [tl]);
  const cues = useMemo(() => new Map<string, Cue[]>(tl.items.map(it => {
    const c = clips.get(it.clipId);
    return [it.id, c ? cuesFor(c, it, maxLineChars(w, h)) : []];
  })), [tl, clips, w, h]);

  const media = <T extends HTMLMediaElement>(pool: Map<string, T>, url: string, make: () => T) => {
    let el = pool.get(url);
    if (!el) { el = make(); el.src = url; el.preload = 'auto'; pool.set(url, el); const redraw = () => !stateRef.current.playing && drawRef.current(stateRef.current.time); el.addEventListener('seeked', redraw); el.addEventListener('loadeddata', redraw); }
    return el;
  };
  const videoEl = (url: string) => media(videos.current, url, () => { const v = document.createElement('video'); v.muted = true; v.playsInline = true; return v; });
  const audioEl = (url: string) => media(audios.current, url, () => document.createElement('audio'));

  // 미리 로드
  useEffect(() => {
    for (const it of tl.items) {
      const u = videoUrlOf(it.clipId, it.takeId); if (u) videoEl(u);
      const a = clips.get(it.clipId)?.tts_url; if (a) audioEl(a);
    }
  }, [tl, clips]);   // eslint-disable-line
  useEffect(() => () => {
    for (const m of [...videos.current.values(), ...audios.current.values()]) { m.pause(); m.removeAttribute('src'); m.load(); }
    videos.current.clear(); audios.current.clear();   // 다시 마운트되면 새로 만든다 (StrictMode 이중 실행 대비)
  }, []);

  const stateRef = useRef({ time, playing });
  stateRef.current = { time, playing };

  function draw(t: number) {
    const ctx = canvas.current?.getContext('2d'); if (!ctx) return;
    const isPlaying = stateRef.current.playing;
    ctx.fillStyle = '#000'; ctx.fillRect(0, 0, w, h);
    const idx = lay.findIndex(e => t >= e.start && t < e.end);
    const i = idx >= 0 ? idx : t >= total && lay.length ? lay.length - 1 : -1;
    const activeVideo = new Set<HTMLMediaElement>();
    if (i >= 0) {
      const { item: it, start, end } = lay[i];
      const local = Math.min(t - start, end - start - 0.001);
      const clip = clips.get(it.clipId);
      const url = videoUrlOf(it.clipId, it.takeId);
      if (url) {
        const v = videoEl(url); activeVideo.add(v);
        const expected = Math.min(it.in + local, (v.duration || Infinity) - 0.05);
        if (isPlaying) {
          if (v.paused) { v.currentTime = expected; v.play().catch(() => {}); }
          else if (Math.abs(v.currentTime - expected) > 0.35) v.currentTime = expected;
        } else if (!v.seeking && Math.abs(v.currentTime - expected) > 0.04) v.currentTime = expected;
        if (v.readyState >= 2) {
          const z = zoomScale(it.transition === 'zoom' && i > 0, lay[i + 1]?.item.transition === 'zoom', local, end - start);   // 줌 전환 (내보내기와 같은 수식)
          const s = Math.min(w / v.videoWidth, h / v.videoHeight) * z, dw = v.videoWidth * s, dh = v.videoHeight * s;
          ctx.drawImage(v, (w - dw) / 2, (h - dh) / 2, dw, dh);
        }
      }
      // 전환(페이드 투 블랙)
      const fade = tl.settings.fadeSec || 0.4, dur = end - start;
      let alpha = 1;
      if (it.transition === 'fade' && i > 0 && local < fade) alpha = Math.min(alpha, local / fade);
      if (lay[i + 1]?.item.transition === 'fade' && dur - local < fade) alpha = Math.min(alpha, (dur - local) / fade);
      if (alpha < 1) { ctx.fillStyle = `rgba(0,0,0,${1 - Math.max(0, alpha)})`; ctx.fillRect(0, 0, w, h); }
      if (tl.settings.burnSubtitles) {
        const cue = cues.get(it.id)?.find(c => local >= c.start && local < c.end);
        if (cue) drawSubtitle(ctx, cue.text, w, h, tl.settings.subtitleScale || 1, PREVIEW_FONT);
      }
      // 내레이션
      if (clip?.tts_url) {
        const a = audioEl(clip.tts_url); activeVideo.add(a);
        a.volume = Math.min(1, it.volume ?? 1);
        const at = local + (it.audioOffset || 0);   // 나눈 뒤쪽 조각은 음성 중간부터
        if (isPlaying) {
          if (a.paused && at < (a.duration || Infinity) - 0.05) { a.currentTime = at; a.play().catch(() => {}); }
          else if (!a.paused && Math.abs(a.currentTime - at) > 0.3) a.currentTime = at;
        }
      }
    }
    for (const m of [...videos.current.values(), ...audios.current.values()]) if (!activeVideo.has(m) && !m.paused) m.pause();
    if (!isPlaying) for (const a of audios.current.values()) if (!a.paused) a.pause();
  }

  const drawRef = useRef(draw);
  drawRef.current = draw;

  // 재생 루프 — 벽시계 기준으로 시간 진행, 부모에는 약 20Hz로 알림
  const base = useRef({ t: 0, wall: 0, lastSent: -1 });
  useEffect(() => {
    if (!playing) { draw(time); return; }
    base.current = { t: time >= total - 0.05 ? 0 : time, wall: performance.now(), lastSent: time };
    let raf = 0, lastPush = 0;
    const loop = (now: number) => {
      const t = base.current.t + (now - base.current.wall) / 1000;
      if (t >= total) { drawRef.current(total); onTime(total); onEnd(); return; }
      drawRef.current(t);
      if (now - lastPush > 50) { lastPush = now; base.current.lastSent = t; onTime(t); }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => { cancelAnimationFrame(raf); for (const m of [...videos.current.values(), ...audios.current.values()]) m.pause(); };
  }, [playing, tl]);   // eslint-disable-line
  // 재생 중 사용자가 탐색하면 기준점 재설정
  useEffect(() => {
    if (playing && Math.abs(time - base.current.lastSent) > 0.1) base.current = { t: time, wall: performance.now(), lastSent: time };
    if (!playing) draw(time);
  }, [time]);   // eslint-disable-line

  return <canvas ref={canvas} width={w} height={h} className="preview-canvas" style={{ aspectRatio: `${w}/${h}` }} />;
}
