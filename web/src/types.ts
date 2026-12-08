import type { Timeline } from '@shared/timeline';
export type Stage = 'pending' | 'running' | 'done' | 'failed';

export interface Project {
  id: number; title: string; topic: string; source_text: string; style: string; aspect: '16:9' | '9:16';
  target_sec: number; audience: string; perspective: string; voice_id: string | null; character_voice_id: string | null;
  gen_mode: string; mg_style?: string | null; mg_styles?: string | null; notes: string; synopsis: string | null; script_md: string | null;
  status: string; stage: string | null; error: string | null; started_at: string | null; finished_at: string | null;
  ready_ms: number | null; export_url: string | null; running: boolean; ask_assets?: number; assets_confirmed?: number; created_at: string; clip_count?: number; owner_email?: string | null;
}
export interface ProjectList { items: Project[]; total: number; page: number; pageSize: number; counts: Record<string, number> }
export interface Asset { id: number; role: string; filename: string; mime: string; note: string; url: string }
export interface Scene {
  id: number; ord: number; title: string; summary: string | null; visual: string | null; speaker: string;
  mode: 'narration' | 'character'; asset_ids: number[]; facts: { quote: string; verified: boolean }[]; text: string; needs?: Need[]; render?: string | null; voice?: string | null; mg_style?: string | null;
  directions?: { id: string; name: string; source: string }[];   // 연출 근거가 된 지식베이스 노트
}
export interface Need { id: string; role: string; label: string; why: string; required: boolean; asset_id: number | null; skipped: boolean }
export interface Take { id: number; source: string; fallback_level: number | null; level_ko: string | null; note: string | null; url: string; created_at: string }
export interface Clip {
  id: number; scene_id: number; seq: number; text: string; directing: string; busy: boolean;
  tts_status: Stage; tts_url: string | null; duration_ms: number | null; alignment_json: string | null; tts_error: string | null;
  prompt_status: Stage; prompt_text: string | null; prompt_summary: string | null; prompt_issues: string[]; ref_asset_ids: number[]; prompt_error: string | null;
  video_status: Stage; video_url: string | null; video_error: string | null; fallback_level: number | null;
  kind: 'video' | 'motion' | null;
  takes: Take[];
  video_sec?: number; video_credits?: number;   // 시댄스로 만들 때의 청구 길이·크레딧
}
export interface EventRow { id: number; clip_id: number | null; level: string; message: string; ts: string }
export interface ProjectView {
  project: Project; assets: Asset[]; scenes: Scene[]; clips: Clip[]; timeline: Timeline | null; events: EventRow[];
  cost: { claude_usd: number; tts_chars: number; video_sec: number; claude_by?: { purpose: string; usd: number; calls: number }[]; tts_usd?: number; video_usd?: number; video_credits?: number; total_usd?: number };
  render: { status: 'running' | 'done' | 'failed'; progress: number; url: string | null; error?: string } | null;
  outputDir: string;
}
export interface MgStyle { slug: string; name: string; desc: string; en: string; category: string; recommended: boolean; thumb: string }
export interface Meta {
  styles: { id: string; name: string; desc: string }[];
  mgStyles: MgStyle[];
  roles: { id: string; name: string }[];
  voices: { id: string; name: string }[];
  charVoices?: { id: string; name: string }[];   // 시댄스 인물 대사용 6종 (어린/젊은/중년 × 여/남)
  modes: { id: string; name: string; desc: string }[];
}
