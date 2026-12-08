// 경로·환경변수·공통 상수
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DATA = process.env.DATA_DIR || path.join(ROOT, 'data');          // pipeline.db · 업로드 · 중간 산출물
export const OUTPUT_ROOT = process.env.OUTPUT_ROOT || path.join(ROOT, 'output'); // 사람이 보는 산출 폴더
export const PORT = Number(process.env.PORT || 4300);
export const IS_PROD = process.env.NODE_ENV === 'production';
for (const d of [DATA, OUTPUT_ROOT]) fs.mkdirSync(d, { recursive: true });

export const env = {
  anthropicKey: () => process.env.ANTHROPIC_API_KEY?.trim() || '',
  anthropicModel: () => process.env.ANTHROPIC_MODEL?.trim() || 'claude-opus-5-5',
  elevenKey: () => process.env.ELEVENLABS_API_KEY?.trim() || '',
  elevenModel: () => process.env.ELEVENLABS_MODEL?.trim() || 'eleven_v3',
  elevenVoice: () => process.env.ELEVENLABS_VOICE_ID?.trim() || '',
  runwayKey: () => process.env.RUNWAY_API_KEY?.trim() || '',
  runwayModel: () => process.env.RUNWAY_MODEL?.trim() || 'seedance2_5',
  runwayVersion: () => process.env.RUNWAY_API_VERSION?.trim() || '2024-11-06',
  runwayConcurrency: () => Math.max(1, Number(process.env.RUNWAY_CONCURRENCY || 3)),     // 현재 Runway 등급의 seedance2_5 동시 생성 한도 3
  claudeConcurrency: () => Math.max(1, Number(process.env.CLAUDE_CONCURRENCY || 20)),     // 모션그래픽 구성 동시 작성 수 (가장 오래 걸리는 단계)
  mgConcurrency: () => Math.max(1, Number(process.env.MG_CONCURRENCY || 3)),             // HyperFrames 검사·렌더 동시 실행 수
  // 단가(추정) — 실제 청구는 각 서비스 요금제를 따른다. 진행 화면의 '총 사용 비용' 환산에만 쓴다
  ttsUsdPer1k: () => parseFloat(process.env.ELEVENLABS_USD_PER_1K_CHARS || '') || 0.2,   // ElevenLabs v3: 1,000자당 USD
  runwayCreditsPerSec: () => parseFloat(process.env.RUNWAY_CREDITS_PER_SEC || '') || 20,   // seedance2_5 480p: 초당 20크레딧 (1크레딧 = $0.01)
  anthropicBudget: () => parseFloat(process.env.ANTHROPIC_CREDIT_USD || '') || null,
  fontPath: () => process.env.SUBTITLE_FONT || '',
};

// 한국어 내레이션 발화 속도(자/초, 공백 포함). 15초 고정 분할의 기준
export const CPS = Number(process.env.NARRATION_CPS || 7);
export const CLIP_MAX_SEC = 15;
export const CLIP_MIN_SEC = 8;

export const ASPECTS = {
  // ratio = 시댄스에 요청하는 해상도(480p — 크레딧 절약), w·h = 최종 영상·사진 모션 크기(720p)
  '16:9': { ratio: '854:480', w: 1280, h: 720 },
  '9:16': { ratio: '480:854', w: 720, h: 1280 },
} as const;
export type Aspect = keyof typeof ASPECTS;

// 레퍼런스 사진 역할 — @Image 번호도 이 순서로 매긴다 (인물 → 복식 → 유물 → 배경 → 기타)
export const ROLES = ['person', 'costume', 'artifact', 'background', 'other'] as const;
export type Role = typeof ROLES[number];
export const ROLE_KO: Record<Role, string> = { person: '인물', costume: '복식', artifact: '유물', background: '배경', other: '기타' };

// 생성 모드 — full: 전부 실제 API / saver: Runway 대신 사진 모션(크레딧 0) / offline: 외부 API 없이 전 과정 모의
export const GEN_MODES = ['full', 'saver', 'offline'] as const;
export type GenMode = typeof GEN_MODES[number];
