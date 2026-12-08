// ElevenLabs v3 용 대본 정리 — 화면에 보이는 자막(clip.text)은 그대로 두고, 음성으로 보내는 글만 읽기 좋게 바꾼다
//  · 숫자·단위는 한국어로 풀어 쓴다 (1443년 → 천사백사십삼 년, 5만 원 → 오만 원, 50% → 오십 퍼센트)
//  · 오독하기 쉬운 기호(따옴표·별표·꺾쇠 등)를 지우고, 괄호·물결표를 말로 풀어 쓴다
//  · [sighs] 같은 영어 감정 태그는 남긴다 — 자막과 영상 프롬프트의 대사에서는 뺀다
//  · 문장이 마침표 없이 끝나면 마침표를 붙이고, 문단 사이의 빈 줄은 쉬는 시간으로 유지한다
import type { Alignment } from './tts.ts';

const DIG = '영일이삼사오육칠팔구';
function four(n: number): string {          // 1 ~ 9999
  let s = '';
  const t = Math.floor(n / 1000), h = Math.floor(n / 100) % 10, d = Math.floor(n / 10) % 10, o = n % 10;
  if (t) s += (t === 1 ? '' : DIG[t]) + '천';
  if (h) s += (h === 1 ? '' : DIG[h]) + '백';
  if (d) s += (d === 1 ? '' : DIG[d]) + '십';
  if (o) s += DIG[o];
  return s;
}
// 한자어 수 — 만·억·조 묶음 사이에 띄어쓴다 (109000 → 십만 구천)
export function sino(n: number): string {
  if (!Number.isFinite(n) || n < 0 || n >= 1e16) return String(n);
  if (n === 0) return '영';
  const units = ['', '만', '억', '조'], out: string[] = [];
  for (let g = 0; n > 0; g++, n = Math.floor(n / 10000)) { const part = n % 10000; if (part) out.unshift((part === 1 && g > 0 ? '일' : four(part)) + units[g]); }
  return out.join(' ');
}
const NUM = String.raw`(\d{1,3}(?:,\d{3})+|\d+)`;
const val = (s: string) => Number(s.replace(/,/g, ''));
const TAG = /\[[a-z][a-z ]{1,24}\]/gi;

export function prepareTtsText(raw: string): string {
  let t = raw.replace(/\r/g, '');
  // 영어 감정 태그만 지켜 두고 나머지 대괄호(지문 등)는 지운다
  const tags: string[] = [];
  t = t.replace(TAG, m => { tags.push(m.toLowerCase()); return `\u0001${tags.length - 1}\u0001`; });
  t = t.replace(/\[[^\]]*\]/g, ' ');
  // 범위: 1397~1450 → 천삼백구십칠에서 천사백오십 (뒤 숫자의 단위는 아래 규칙이 이어서 처리)
  const UNIT = '(?=\\s*(?:년|개월|월|일|원|%|퍼센트|GB|기가|만|억|조))';   // 뒤 숫자에 단위가 붙어 있으면 그 단위 규칙이 뒤 숫자를 읽는다
  t = t.replace(new RegExp(`${NUM}\\s*[~∼～]\\s*${NUM}${UNIT}`, 'g'), (_, a, b) => `${sino(val(a))}에서 ${b}`);
  t = t.replace(new RegExp(`${NUM}\\s*[~∼～]\\s*${NUM}`, 'g'), (_, a, b) => `${sino(val(a))}에서 ${sino(val(b))}`);
  // 단위 있는 수
  t = t.replace(new RegExp(`${NUM}\\s*(조|억|만)(?=\\s*(?:\\d|원|$|[^가-힣]))`, 'g'), (_, n, u) => `${sino(val(n))}${u} `);
  t = t.replace(new RegExp(`${NUM}\\s*개월`, 'g'), (_, n) => `${sino(val(n))} 개월`);
  t = t.replace(new RegExp(`${NUM}\\s*(월|일)(?![가-힣]*[0-9])`, 'g'), (_, n, u) => `${sino(val(n))}${u}`);
  t = t.replace(new RegExp(`${NUM}\\s*년`, 'g'), (_, n) => `${sino(val(n))} 년`);
  t = t.replace(new RegExp(`${NUM}\\s*원`, 'g'), (_, n) => `${sino(val(n))} 원`);
  t = t.replace(new RegExp(`${NUM}\\s*(?:%|퍼센트)`, 'g'), (_, n) => `${sino(val(n))} 퍼센트`);
  t = t.replace(new RegExp(`${NUM}\\s*(?:GB|gb|기가바이트|기가)`, 'g'), (_, n) => `${sino(val(n))}기가`);
  // 괄호 — 안의 말을 쉼표로 풀어 읽는다 (뒤에 조사가 바로 붙으면 쉼표를 생략)
  t = t.replace(/[(（]([^)）]*)[)）]/g, (_, inner, off, s) => { const next = s[off + _.length] || ''; return /[은는이가을를의에도와과로]/.test(next) ? `, ${inner.trim()}` : `, ${inner.trim()}, `; });
  // 오독하기 쉬운 기호 제거
  t = t.replace(/["“”‘’'`*_#<>{}|\\^]/g, '').replace(/[~∼～]/g, ' ').replace(/[·•]/g, ' ').replace(/[—–]/g, ', ');
  t = t.replace(/\s*,\s*,+/g, ', ').replace(/,\s*([.!?])/g, '$1');
  // 공백·쉼: 한 줄 안은 한 줄로, 빈 줄(문단)은 그대로 두 줄
  t = t.split(/\n{2,}/).map(par => par.replace(/\s*\n\s*/g, ' ').replace(/[ \t]{2,}/g, ' ').trim()).filter(Boolean)
    .map(par => /[.!?…。]$|\u0001\d+\u0001$/.test(par) ? par : par + '.').join('\n\n');
  return t.replace(/\u0001(\d+)\u0001/g, (_, i) => tags[+i]);
}

// 자막·영상 프롬프트용 — 음성에서 실제로 읽히는 말 (감정 태그 제외)
export const spokenText = (raw: string) => prepareTtsText(raw).replace(TAG, '').replace(/\s{2,}/g, ' ').replace(/\s+([.,!?])/g, '$1').trim();
export const stripTags = (raw: string) => raw.replace(TAG, '').replace(/[ \t]{2,}/g, ' ').trim();

// 음성 글자 타임스탬프를 화면 글(자막)의 글자 수에 비례해 옮긴다 — 숫자를 풀어 쓰면 두 글의 길이가 달라지기 때문
export function remapAlignment(al: Alignment, display: string): Alignment {
  const chars = [...display], n = chars.length, m = al.characters.length;
  if (!n || !m || m === n) return al;
  const st: number[] = [], en: number[] = [];
  for (let j = 0; j < n; j++) {
    const i0 = Math.min(m - 1, Math.floor(j * m / n)), i1 = Math.min(m - 1, Math.max(i0, Math.ceil((j + 1) * m / n) - 1));
    st.push(al.character_start_times_seconds[i0]); en.push(al.character_end_times_seconds[i1]);
  }
  return { characters: chars, character_start_times_seconds: st, character_end_times_seconds: en };
}
