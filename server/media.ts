// FFmpeg / ffprobe 헬퍼
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export function ffmpeg(args: string[], timeoutMs = 10 * 60_000): Promise<void> {
  return new Promise((resolve, reject) => execFile('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', ...args],
    { timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024 },
    (err, _o, stderr) => err ? reject(new Error(`ffmpeg: ${(stderr || err.message).slice(-800)}`)) : resolve()));
}

export function probeDurationMs(file: string): Promise<number> {
  return new Promise(r => execFile('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file],
    (e, o) => r(e ? 0 : Math.round(parseFloat(o) * 1000) || 0)));
}

export const isVideo = (mime?: string | null) => !!mime?.startsWith('video/');
export const isImage = (mime?: string | null) => !!mime?.startsWith('image/');

// Claude 비전 입력용: 긴 변 1024px JPEG로 축소 (5MB 제한 회피 + 토큰 절약)
export async function toVisionJpeg(src: string, cacheDir: string): Promise<string> {
  fs.mkdirSync(cacheDir, { recursive: true });
  const out = path.join(cacheDir, `${path.basename(src)}.vision.jpg`);
  if (!fs.existsSync(out)) await ffmpeg(['-i', src, '-vf', "scale='if(gt(iw,ih),min(1024,iw),-2)':'if(gt(iw,ih),-2,min(1024,ih))'", '-frames:v', '1', '-q:v', '4', out]);
  return out;
}

// 사진 한 장 → 천천히 줌/팬하는 영상 (Runway 실패 시 최종 폴백, 절약·오프라인 모드의 기본 생성기)
export async function kenBurns(opts: { image?: string | null; out: string; sec: number; w: number; h: number; tint?: string; seed?: number }) {
  const { out, sec, w, h } = opts;
  const frames = Math.max(1, Math.round(sec * 30));
  fs.mkdirSync(path.dirname(out), { recursive: true });
  if (!opts.image) {
    // 사진이 없으면 어두운 그라데이션 배경
    return ffmpeg(['-f', 'lavfi', '-i', `gradients=s=${w}x${h}:c0=0x1d1b26:c1=0x3b3346:duration=${sec}:speed=0.01:r=30`,
      '-t', String(sec), '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-an', out]);
  }
  const zoomIn = (opts.seed ?? 0) % 2 === 0;
  const z = zoomIn ? `min(1+0.12*on/${frames},1.12)` : `max(1.12-0.12*on/${frames},1)`;
  const pan = ['iw/2-(iw/zoom/2)', `(iw-iw/zoom)*on/${frames}`, `(iw-iw/zoom)*(1-on/${frames})`][(opts.seed ?? 0) % 3];
  // 2배 크기로 채운 뒤 zoompan → 떨림 없는 부드러운 움직임
  const vf = [
    `scale=${w * 2}:${h * 2}:force_original_aspect_ratio=increase`, `crop=${w * 2}:${h * 2}`,
    `zoompan=z='${z}':x='${pan}':y='ih/2-(ih/zoom/2)':d=${frames}:s=${w}x${h}:fps=30`,
    opts.tint || 'null', 'format=yuv420p',
  ].join(',');
  return ffmpeg(['-loop', '1', '-i', opts.image, '-vf', vf, '-frames:v', String(frames), '-c:v', 'libx264', '-preset', 'veryfast', '-an', out]);
}
