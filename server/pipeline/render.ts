// 최종 export — 타임라인 → FFmpeg 합성
//  아이템마다 [트림한 영상 + 내레이션 + 자막 PNG 오버레이 + 페이드]로 세그먼트를 만들고 concat.
//  자막은 화면에 굽고(옵션), 동시에 SRT·mp4 소프트 자막 트랙으로도 넣는다.
//  (자막 PNG는 @napi-rs/canvas로 그림 — ffmpeg 빌드에 libass/drawtext가 없어도 동작)
import fs from 'node:fs';
import path from 'node:path';
import { createCanvas, GlobalFonts } from '@napi-rs/canvas';
import { DATA, OUTPUT_ROOT, ASPECTS, env, type Aspect } from '../config.ts';
import { q, log, setProject, type Clip } from '../db.ts';
import { ffmpeg, probeDurationMs } from '../media.ts';
import { cuesFor, drawSubtitle, itemDur, layout, maxLineChars, ZOOM_MAX, ZOOM_SEC, type Timeline } from '../../shared/timeline.ts';
import { buildScriptMarkdown } from './script.ts';
import { styleOf } from './styles.ts';

let fontFamily: string | null | undefined;
function subtitleFont(): string | null {
  if (fontFamily !== undefined) return fontFamily;
  const candidates = [env.fontPath(), '/System/Library/Fonts/AppleSDGothicNeo.ttc', '/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc',
    '/usr/share/fonts/truetype/nanum/NanumGothicBold.ttf', '/Library/Fonts/Arial Unicode.ttf'].filter(Boolean);
  for (const f of candidates) if (fs.existsSync(f) && GlobalFonts.registerFromPath(f, 'SubtitleFont')) return (fontFamily = 'SubtitleFont');
  console.warn('[render] 한글 자막 폰트를 찾지 못해 자막 굽기를 건너뜁니다 (SUBTITLE_FONT로 지정 가능)');
  return (fontFamily = null);
}

function subtitlePng(text: string, w: number, h: number, scale: number, file: string) {
  const c = createCanvas(w, h);
  drawSubtitle(c.getContext('2d'), text, w, h, scale, subtitleFont()!);
  fs.writeFileSync(file, c.toBuffer('image/png'));
}

const srtTime = (t: number) => {
  const ms = Math.round(t * 1000), h = Math.floor(ms / 3600000), m = Math.floor(ms / 60000) % 60, s = Math.floor(ms / 1000) % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms % 1000).padStart(3, '0')}`;
};

export const renderJobs = new Map<number, { status: 'running' | 'done' | 'failed'; progress: number; path?: string; error?: string; startedAt: number }>();

export function videoPathOf(item: Timeline['items'][number], clip: Clip | undefined): string | null {
  const take = item.takeId ? q.take(item.takeId) : undefined;
  return take?.path || clip?.video_path || null;
}

// 줌 전환 필터 — shared/timeline.ts 의 zoomScale 과 같은 수식 (t = 이 구간 안의 초). 확대 후 가운데를 잘라 원래 크기로 돌린다
export function zoomFilter(zoomIn: boolean, zoomOut: boolean, dur: number, w: number, h: number): string {
  const k = ZOOM_MAX - 1;
  const zin = zoomIn ? `+${k}*(1-min(t/${ZOOM_SEC},1))` : '';
  const zout = zoomOut ? `+${k}*clip((t-${(dur - ZOOM_SEC).toFixed(3)})/${ZOOM_SEC},0,1)` : '';
  const z = `(1${zin}${zout})`;
  return `scale=w='trunc(iw*${z}/2)*2':h='trunc(ih*${z}/2)*2':eval=frame,crop=${w}:${h}`;
}

export async function renderTimeline(projectId: number, tl: Timeline): Promise<string> {
  const p = q.project(projectId)!;
  const { w, h } = ASPECTS[(p.aspect as Aspect)] || ASPECTS['16:9'];
  const clips = new Map(q.clips(projectId).map(c => [c.id, c]));
  const items = tl.items.filter(it => clips.has(it.clipId));
  if (!items.length) throw new Error('타임라인이 비어 있습니다');
  const job = { status: 'running' as const, progress: 0, startedAt: Date.now() };
  renderJobs.set(projectId, job);
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  const work = path.join(DATA, 'render', String(projectId), stamp); fs.mkdirSync(work, { recursive: true });
  const burn = tl.settings.burnSubtitles && !!subtitleFont();
  const fade = tl.settings.fadeSec || 0.4;
  const srt: string[] = [];
  const segs: string[] = [];
  try {
    const lay = layout({ ...tl, items });
    for (let i = 0; i < items.length; i++) {
      const it = items[i], clip = clips.get(it.clipId)!, dur = itemDur(it), at = lay[i].start;
      const src = videoPathOf(it, clip);
      const cues = cuesFor(clip, it, maxLineChars(w, h));
      cues.forEach(c => srt.push(`${srt.length + 1}\n${srtTime(at + c.start)} --> ${srtTime(at + c.end)}\n${c.text}\n`));
      const args: string[] = [];
      if (src && fs.existsSync(src)) args.push('-ss', it.in.toFixed(3), '-t', dur.toFixed(3), '-i', src);
      else args.push('-f', 'lavfi', '-t', dur.toFixed(3), '-i', `color=c=0x1d1b26:s=${w}x${h}:r=30`);
      if (clip.tts_path && fs.existsSync(clip.tts_path)) args.push(...(it.audioOffset ? ['-ss', it.audioOffset.toFixed(3)] : []), '-i', clip.tts_path);   // 나눈 뒤쪽 조각은 음성 중간부터
      else args.push('-f', 'lavfi', '-t', dur.toFixed(3), '-i', 'anullsrc=r=48000:cl=stereo');
      const fadeIn = it.transition === 'fade' && i > 0, fadeOut = items[i + 1]?.transition === 'fade';
      const zoomIn = it.transition === 'zoom' && i > 0, zoomOut = items[i + 1]?.transition === 'zoom';
      let f = `[0:v]scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1,fps=30,tpad=stop_mode=clone:stop_duration=${dur.toFixed(3)},trim=0:${dur.toFixed(3)},setpts=PTS-STARTPTS`;
      if (zoomIn || zoomOut) f += `,${zoomFilter(zoomIn, zoomOut, dur, w, h)}`;
      if (fadeIn) f += `,fade=t=in:st=0:d=${fade}`;
      if (fadeOut) f += `,fade=t=out:st=${Math.max(0, dur - fade).toFixed(3)}:d=${fade}`;
      f += '[v0]';
      let last = 'v0';
      if (burn) cues.forEach((c, k) => {
        const png = path.join(work, `sub_${i}_${k}.png`);
        subtitlePng(c.text, w, h, tl.settings.subtitleScale || 1, png);
        args.push('-i', png);
        f += `;[${last}][${k + 2}:v]overlay=0:0:enable='between(t,${c.start.toFixed(3)},${c.end.toFixed(3)})'[v${k + 1}]`;
        last = `v${k + 1}`;
      });
      let a = `[1:a]aresample=48000,aformat=channel_layouts=stereo,volume=${(it.volume ?? 1).toFixed(2)},apad,atrim=0:${dur.toFixed(3)},asetpts=PTS-STARTPTS`;
      if (fadeIn) a += `,afade=t=in:st=0:d=${Math.min(0.15, fade)}`;
      if (fadeOut) a += `,afade=t=out:st=${Math.max(0, dur - 0.15).toFixed(3)}:d=0.15`;
      f += `;${a}[a]`;
      const seg = path.join(work, `seg_${String(i).padStart(3, '0')}.mp4`);
      await ffmpeg([...args, '-filter_complex', f, '-map', `[${last}]`, '-map', '[a]', '-t', dur.toFixed(3),
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', '-r', '30',
        '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2', seg]);
      segs.push(seg);
      job.progress = Math.round(((i + 1) / items.length) * 90);
    }
    const list = path.join(work, 'concat.txt');
    fs.writeFileSync(list, segs.map(s => `file '${s.replace(/'/g, "'\\''")}'`).join('\n'));
    const joined = path.join(work, 'joined.mp4');
    await ffmpeg(['-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', joined]);
    const srtFile = path.join(work, 'final.srt'); fs.writeFileSync(srtFile, srt.join('\n'));
    const exportDir = path.join(DATA, 'exports', String(projectId)); fs.mkdirSync(exportDir, { recursive: true });
    const final = path.join(exportDir, `final_${stamp}.mp4`);
    await ffmpeg(['-i', joined, '-i', srtFile, '-map', '0', '-map', '1', '-c', 'copy', '-c:s', 'mov_text', '-metadata:s:s:0', 'language=kor', '-movflags', '+faststart', final]);
    fs.copyFileSync(srtFile, final.replace(/\.mp4$/, '.srt'));
    fs.rmSync(work, { recursive: true, force: true });
    const outDir = writeOutputFolder(projectId, final);
    setProject(projectId, { export_path: final });
    Object.assign(job, { status: 'done', progress: 100, path: final });
    log(projectId, `최종 영상 export 완료 (${((await probeDurationMs(final)) / 1000).toFixed(1)}초) → ${outDir}`);
    return final;
  } catch (e: any) {
    Object.assign(job, { status: 'failed', error: e.message });
    log(projectId, `export 실패: ${e.message}`, 'error');
    throw e;
  }
}

// 사람이 보는 산출 폴더: {제목}_{id}/  01_씬제목/clip_01.mp4 · _tts/ · 기획서.md · 대본.md · final.mp4 · final.srt
const safe = (s: string) => s.replace(/[\\/:*?"<>|]/g, '_').replace(/\s+/g, '').slice(0, 40);
export const projectOutputDir = (pid: number) => { const p = q.project(pid)!; return path.join(OUTPUT_ROOT, `${safe(p.title || p.topic || '역사영상')}_${pid}`); };

export function writeOutputFolder(pid: number, final?: string) {
  const p = q.project(pid)!, base = projectOutputDir(pid);
  fs.mkdirSync(path.join(base, '_tts'), { recursive: true });
  const scenes = q.scenes(pid), clips = q.clips(pid);
  for (const s of scenes) {
    const dir = path.join(base, `${String(s.ord).padStart(2, '0')}_${safe(s.title)}`);
    fs.mkdirSync(dir, { recursive: true });
    for (const c of clips.filter(c => c.scene_id === s.id)) {
      const name = `clip_${String(c.seq).padStart(2, '0')}`;
      if (c.video_path && fs.existsSync(c.video_path)) fs.copyFileSync(c.video_path, path.join(dir, `${name}.mp4`));
      if (c.tts_path && fs.existsSync(c.tts_path)) fs.copyFileSync(c.tts_path, path.join(base, '_tts', `${String(s.ord).padStart(2, '0')}_${name}.mp3`));
      if (c.prompt_text) fs.writeFileSync(path.join(dir, `${name}_prompt.txt`), c.prompt_text);
    }
  }
  const style = styleOf(p.style);
  fs.writeFileSync(path.join(base, '기획서.md'), `# ${p.title}\n\n- 주제: ${p.topic}\n- 스타일: ${style.name}\n- 길이 목표: ${p.target_sec}초 · ${p.aspect}\n\n## 시놉시스\n${p.synopsis || ''}\n\n## 씬 구성표\n| # | 제목 | 화자 | 요약 | 근거 사료 |\n|---|---|---|---|---|\n` +
    scenes.map(s => `| ${s.ord} | ${s.title} | ${s.speaker} | ${s.summary || ''} | ${JSON.parse(s.facts_json).map((f: any) => `${f.verified ? '✓' : '⚠'} ${f.quote}`).join('<br>')} |`).join('\n') + '\n');
  fs.writeFileSync(path.join(base, '대본.md'), p.script_md || buildScriptMarkdown(scenes));
  if (final) { fs.copyFileSync(final, path.join(base, 'final.mp4')); fs.copyFileSync(final.replace(/\.mp4$/, '.srt'), path.join(base, 'final.srt')); }
  return base;
}
