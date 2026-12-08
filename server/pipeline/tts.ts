// 클립별 내레이션 음성 — ElevenLabs(eleven_v3) 문자별 타임스탬프 포함
// 오프라인 모드: macOS `say`(한국어 Yuna) → 없으면 무음. 타임스탬프는 글자 수 비례로 근사
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { DATA, CPS, env } from '../config.ts';
import { ffmpeg, probeDurationMs } from '../media.ts';
import { run, type Clip } from '../db.ts';
import { NARRATION_VOICES } from './voices.ts';
import { prepareTtsText, remapAlignment } from './ttsText.ts';

export interface Alignment { characters: string[]; character_start_times_seconds: number[]; character_end_times_seconds: number[] }
export interface TtsResult { tts_path: string; duration_ms: number; alignment_json: string | null }

// 나레이션 목소리는 남자·여자 2종만 쓴다 (인물 목소리 6종은 voices.ts — 기획이 씬마다 골라 준다)
export const VOICES = NARRATION_VOICES.map(v => ({ ...v }));
export async function listVoices() { return VOICES; }

const ttsDir = (pid: number) => { const d = path.join(DATA, 'tts', String(pid)); fs.mkdirSync(d, { recursive: true }); return d; };

export async function elevenTTS(clip: Clip, voiceId: string): Promise<TtsResult> {
  const key = env.elevenKey();
  if (!key) throw new Error('ELEVENLABS_API_KEY가 .env에 없습니다');
  if (!voiceId) throw new Error('보이스가 지정되지 않았습니다');
  const model = env.elevenModel();
  // v3는 stability 0 / 0.5 / 1만 허용 — 기존 파이프라인에서 승인된 톤(0.5 / 0.75) 유지
  const voice_settings = /^eleven_v[34]/.test(model) ? { stability: 0.5, similarity_boost: 0.75 } : { stability: 0.5, similarity_boost: 0.8, style: 0.2, use_speaker_boost: true };
  const headers = { 'xi-api-key': key, 'content-type': 'application/json' };
  const spoken = prepareTtsText(clip.text);   // 자막은 clip.text 그대로, 음성으로 보내는 글만 정리
  const body = JSON.stringify({ text: spoken, model_id: model, voice_settings, language_code: 'ko' });
  const file = path.join(ttsDir(clip.project_id), `clip_${clip.id}_${Date.now()}.mp3`);
  let res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voiceId}/with-timestamps`, { method: 'POST', headers, body });
  let result: TtsResult;
  if (res.ok) {
    const j: any = await res.json();
    fs.writeFileSync(file, Buffer.from(j.audio_base64, 'base64'));
    const ends = j.alignment?.character_end_times_seconds || [];
    result = { tts_path: file, duration_ms: Math.round((ends.at(-1) || 0) * 1000) || await probeDurationMs(file), alignment_json: j.alignment ? JSON.stringify(remapAlignment(j.alignment, clip.text)) : null };
  } else {
    const firstErr = `${res.status}: ${(await res.text()).slice(0, 300)}`;
    if (res.status === 401 || res.status === 402 || res.status === 429) throw new Error(`ElevenLabs ${firstErr}`);
    res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voiceId}`, { method: 'POST', headers: { ...headers, accept: 'audio/mpeg' }, body });
    if (!res.ok) throw new Error(`ElevenLabs(${model}) ${firstErr} / plain ${res.status}: ${(await res.text()).slice(0, 300)}`);
    fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
    const ms = await probeDurationMs(file);
    result = { tts_path: file, duration_ms: ms, alignment_json: JSON.stringify(linearAlignment(clip.text, ms / 1000)) };
  }
  run('INSERT INTO tts_usage (project_id, chars) VALUES (?,?)', clip.project_id, spoken.length);
  return result;
}

export async function offlineTTS(clip: Clip): Promise<TtsResult> {
  const file = path.join(ttsDir(clip.project_id), `clip_${clip.id}_${Date.now()}.mp3`);
  const aiff = file.replace(/\.mp3$/, '.aiff');
  const said = await new Promise<boolean>(r => execFile('say', ['-v', 'Yuna', '-r', '230', '-o', aiff, clip.text], e => r(!e)));
  if (said) { await ffmpeg(['-i', aiff, '-ar', '44100', '-ac', '1', '-b:a', '128k', file]); fs.rmSync(aiff, { force: true }); }
  else await ffmpeg(['-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=mono', '-t', (clip.text.length / CPS).toFixed(2), '-b:a', '64k', file]);
  const ms = await probeDurationMs(file);
  return { tts_path: file, duration_ms: ms, alignment_json: JSON.stringify(linearAlignment(clip.text, ms / 1000)) };
}

// 타임스탬프가 없을 때 — 글자(공백 제외) 수에 비례해 시간 배분
export function linearAlignment(text: string, sec: number): Alignment {
  const chars = [...text]; const weight = (c: string) => (/\s/.test(c) ? 0.3 : /[,.!?]/.test(c) ? 1.5 : 1);
  const total = chars.reduce((a, c) => a + weight(c), 0) || 1;
  const st: number[] = [], en: number[] = []; let t = 0;
  for (const c of chars) { st.push(+t.toFixed(3)); t += (weight(c) / total) * sec; en.push(+t.toFixed(3)); }
  return { characters: chars, character_start_times_seconds: st, character_end_times_seconds: en };
}

// 구절 단위 타임코드 — 영상 프롬프트 샷 블록·자막 큐에 쓴다
export function phraseTimecodes(al: Alignment | null, maxPhrases = 10, minLen = 6) {
  if (!al?.characters?.length) return [];
  const { characters: ch, character_start_times_seconds: st, character_end_times_seconds: en } = al;
  const out: { text: string; start: number; end: number }[] = []; let text = '', start = st[0] ?? 0;
  for (let i = 0; i < ch.length; i++) {
    text += ch[i];
    if ((/[,.!?~\s]/.test(ch[i]) && text.trim().length >= minLen) || i === ch.length - 1) {
      if (text.trim()) out.push({ text: text.trim(), start, end: en[i] });
      text = ''; start = en[i];
    }
  }
  while (out.length > maxPhrases) {
    let m = 0;
    for (let i = 1; i < out.length - 1; i++) if (out[i].end - out[i].start < out[m].end - out[m].start) m = i;
    out[m] = { text: `${out[m].text} ${out[m + 1].text}`, start: out[m].start, end: out[m + 1].end };
    out.splice(m + 1, 1);
  }
  return out;
}
