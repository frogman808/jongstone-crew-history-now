// 타임라인 블록에 보여 줄 미디어 정보 — 내레이션 실제 파형, 영상 첫 장면 썸네일. 같은 주소는 한 번만 계산해 캐시한다.
import { useEffect, useState } from 'react';

export interface Peaks { peaks: Float32Array; duration: number }
const waveCache = new Map<string, Promise<Peaks | null>>();
let audioCtx: AudioContext | null = null;

async function computePeaks(url: string, buckets = 800): Promise<Peaks | null> {
  try {
    const buf = await (await fetch(url)).arrayBuffer();
    audioCtx ||= new (window.AudioContext || (window as any).webkitAudioContext)();
    const audio = await audioCtx.decodeAudioData(buf);
    const data = audio.getChannelData(0), size = Math.max(1, Math.floor(data.length / buckets));
    const peaks = new Float32Array(buckets);
    let max = 0.0001;
    for (let b = 0; b < buckets; b++) {
      let m = 0; const end = Math.min(data.length, (b + 1) * size);
      for (let i = b * size; i < end; i += 4) { const v = Math.abs(data[i]); if (v > m) m = v; }
      peaks[b] = m; if (m > max) max = m;
    }
    for (let b = 0; b < buckets; b++) peaks[b] /= max;
    return { peaks, duration: audio.duration };
  } catch { return null; }
}

export function useWaveform(url: string | null | undefined) {
  const [p, setP] = useState<Peaks | null>(null);
  useEffect(() => {
    if (!url) { setP(null); return; }
    let alive = true;
    let job = waveCache.get(url); if (!job) { job = computePeaks(url); waveCache.set(url, job); }
    job.then(r => { if (alive) setP(r); });
    return () => { alive = false; };
  }, [url]);
  return p;
}

const thumbCache = new Map<string, Promise<string | null>>();
function makeThumb(url: string): Promise<string | null> {
  return new Promise(resolve => {
    const v = document.createElement('video'); v.muted = true; v.preload = 'auto'; v.playsInline = true; v.src = url;
    const done = (r: string | null) => { v.removeAttribute('src'); v.load(); resolve(r); };
    v.onerror = () => done(null);
    v.onloadeddata = () => { v.currentTime = Math.min(0.4, (v.duration || 1) / 3); };
    v.onseeked = () => {
      try {
        const c = document.createElement('canvas'); c.height = 72; c.width = Math.max(1, Math.round(72 * (v.videoWidth / (v.videoHeight || 1))));
        c.getContext('2d')!.drawImage(v, 0, 0, c.width, c.height); done(c.toDataURL('image/jpeg', 0.6));
      } catch { done(null); }
    };
  });
}
export function useThumb(url: string | null | undefined) {
  const [t, setT] = useState<string | null>(null);
  useEffect(() => {
    if (!url) { setT(null); return; }
    let alive = true;
    let job = thumbCache.get(url); if (!job) { job = makeThumb(url); thumbCache.set(url, job); }
    job.then(r => { if (alive) setT(r); });
    return () => { alive = false; };
  }, [url]);
  return t;
}
