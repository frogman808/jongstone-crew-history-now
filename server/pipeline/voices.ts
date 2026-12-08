// 목소리 목록 — ElevenLabs 보이스 id. 나레이션 2종(남·여)과 영상(시댄스)에 들어가는 인물 6종(나이·성별)
export const NARRATION_VOICES = [
  { id: 'xMFDeM9Ex3CdGGx9m3uS', name: '나레이션 · 남자' },
  { id: 'ksGr5ZY5F2lqnzvPRiPg', name: '나레이션 · 여자' },
];

export const CHARACTER_VOICES = {
  child_f: { id: 'p2xZkzkFxWKwxEX7emTj', name: '어린 여자' },
  young_f: { id: 'O2KReOFLpoR65nz6C9Se', name: '젊은 여자' },
  mid_f: { id: '4p0HBzAAGyju0nYfNntV', name: '중년 여자' },
  child_m: { id: 'dnZGOA54w68T7vLLPFTp', name: '어린 남자' },
  young_m: { id: 'ORfDxGni2FpVI9mXoZhY', name: '젊은 남자' },
  mid_m: { id: 'UUeYkdN1qaI7Ihjcb3zW', name: '중년 남자' },
} as const;
export type CharVoiceKey = keyof typeof CHARACTER_VOICES;
export const CHAR_VOICE_KEYS = Object.keys(CHARACTER_VOICES) as CharVoiceKey[];
export const isCharVoiceKey = (k: unknown): k is CharVoiceKey => typeof k === 'string' && k in CHARACTER_VOICES;
export const charVoiceList = () => CHAR_VOICE_KEYS.map(k => ({ id: k, name: CHARACTER_VOICES[k].name }));

// 인물 대사 목소리 결정: 사용자가 프로젝트에 직접 고른 것 > 기획이 씬에 정한 것 > 중년 남자(역사 인물의 기본)
export function resolveCharVoice(sceneVoice: string | null | undefined, projectChoice: string | null | undefined): string {
  const pick = (v: string | null | undefined) => isCharVoiceKey(v) ? CHARACTER_VOICES[v].id : v && /^[A-Za-z0-9]{15,30}$/.test(v) ? v : null;
  return pick(projectChoice) || pick(sceneVoice) || CHARACTER_VOICES.mid_m.id;
}
