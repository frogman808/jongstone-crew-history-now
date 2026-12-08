// 스키마 변경 이력 — 번호 순서대로 한 번씩만 적용된다 (schema_migrations 테이블에 기록).
// 이미 적용된 마이그레이션의 SQL은 바꾸지 말고, 새 번호를 추가해서 고친다.
export interface Migration { id: number; name: string; sql: string }

export const MIGRATIONS: Migration[] = [
  {
    id: 1, name: 'init_pipeline_tables', sql: `
CREATE TABLE IF NOT EXISTS projects (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL DEFAULT '',
  topic TEXT NOT NULL DEFAULT '',
  source_text TEXT NOT NULL DEFAULT '',
  style TEXT NOT NULL DEFAULT 'real',
  aspect TEXT NOT NULL DEFAULT '16:9',
  target_sec INTEGER NOT NULL DEFAULT 60,
  audience TEXT NOT NULL DEFAULT 'middle',
  perspective TEXT NOT NULL DEFAULT 'narrator',
  voice_id TEXT, character_voice_id TEXT,
  gen_mode TEXT NOT NULL DEFAULT 'full',
  notes TEXT NOT NULL DEFAULT '',
  synopsis TEXT, plan_json TEXT, script_md TEXT,
  status TEXT NOT NULL DEFAULT 'draft',
  stage TEXT, error TEXT,
  started_at TEXT, finished_at TEXT, ready_ms INTEGER,
  export_path TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS assets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL,
  role TEXT NOT NULL DEFAULT 'other',
  path TEXT NOT NULL, filename TEXT, mime TEXT,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS scenes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL, ord INTEGER NOT NULL,
  title TEXT NOT NULL, summary TEXT, visual TEXT,
  speaker TEXT NOT NULL DEFAULT '내레이터',
  mode TEXT NOT NULL DEFAULT 'narration',
  asset_ids TEXT NOT NULL DEFAULT '[]',
  facts_json TEXT NOT NULL DEFAULT '[]',
  text TEXT NOT NULL DEFAULT '',
  manual INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS clips (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL, scene_id INTEGER NOT NULL, seq INTEGER NOT NULL,
  text TEXT NOT NULL,
  directing TEXT NOT NULL DEFAULT '',
  tts_status TEXT NOT NULL DEFAULT 'pending', tts_path TEXT, duration_ms INTEGER, alignment_json TEXT, tts_error TEXT,
  prompt_status TEXT NOT NULL DEFAULT 'pending', prompt_text TEXT, prompt_summary TEXT, prompt_issues TEXT, ref_asset_ids TEXT, prompt_error TEXT,
  video_status TEXT NOT NULL DEFAULT 'pending', video_path TEXT, video_error TEXT, fallback_level INTEGER, runway_task_id TEXT,
  updated_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS takes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  clip_id INTEGER NOT NULL, path TEXT NOT NULL,
  source TEXT NOT NULL,
  fallback_level INTEGER, note TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS timelines (
  project_id INTEGER PRIMARY KEY, json TEXT NOT NULL, updated_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL, clip_id INTEGER,
  level TEXT NOT NULL DEFAULT 'info', message TEXT NOT NULL,
  ts TEXT DEFAULT (strftime('%Y-%m-%d %H:%M:%f','now'))
);
CREATE TABLE IF NOT EXISTS ai_usage (
  id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT DEFAULT (datetime('now')),
  project_id INTEGER, clip_id INTEGER, purpose TEXT, model TEXT,
  in_tokens INTEGER, cache_write INTEGER, cache_read INTEGER, out_tokens INTEGER, cost_usd REAL
);
CREATE TABLE IF NOT EXISTS tts_usage (
  id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT DEFAULT (datetime('now')), project_id INTEGER, chars INTEGER
);
CREATE TABLE IF NOT EXISTS video_usage (
  id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT DEFAULT (datetime('now')), project_id INTEGER, clip_id INTEGER, seconds INTEGER, task_id TEXT
);`,
  },
  {
    id: 2, name: 'users_and_sessions', sql: `
CREATE TABLE users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL DEFAULT '',
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('admin','user')),
  disabled INTEGER NOT NULL DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now')),
  last_login_at TEXT
);
CREATE TABLE sessions (
  id TEXT PRIMARY KEY,                  -- 토큰의 SHA-256 (원본 토큰은 저장하지 않는다)
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT DEFAULT (datetime('now')),
  last_seen_at TEXT DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL,
  ip TEXT, user_agent TEXT
);`,
  },
  {
    id: 3, name: 'project_ownership_and_audit_log', sql: `
ALTER TABLE projects ADD COLUMN user_id INTEGER REFERENCES users(id);
CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT DEFAULT (strftime('%Y-%m-%d %H:%M:%f','now')),
  user_id INTEGER, user_email TEXT,
  action TEXT NOT NULL,
  target_type TEXT, target_id TEXT,
  ip TEXT, request_id TEXT, detail TEXT
);`,
  },
  {
    id: 4, name: 'render_jobs', sql: `
CREATE TABLE render_jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL, user_id INTEGER,
  status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running','done','failed')),
  progress INTEGER NOT NULL DEFAULT 0,
  output_path TEXT, error TEXT,
  started_at TEXT DEFAULT (datetime('now')), finished_at TEXT
);`,
  },
  {
    id: 5, name: 'asset_content_hash', sql: `
ALTER TABLE assets ADD COLUMN sha256 TEXT;
ALTER TABLE assets ADD COLUMN size_bytes INTEGER;`,
  },
  {
    id: 6, name: 'indexes', sql: `
CREATE INDEX IF NOT EXISTS idx_projects_user ON projects(user_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_assets_project ON assets(project_id);
CREATE INDEX IF NOT EXISTS idx_scenes_project ON scenes(project_id, ord);
CREATE INDEX IF NOT EXISTS idx_clips_project ON clips(project_id);
CREATE INDEX IF NOT EXISTS idx_clips_scene ON clips(scene_id, seq);
CREATE INDEX IF NOT EXISTS idx_takes_clip ON takes(clip_id);
CREATE INDEX IF NOT EXISTS idx_events_project ON events(project_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);
CREATE INDEX IF NOT EXISTS idx_audit_ts ON audit_log(id DESC);
CREATE INDEX IF NOT EXISTS idx_audit_user ON audit_log(user_id);
CREATE INDEX IF NOT EXISTS idx_render_jobs_project ON render_jobs(project_id, id DESC);`,
  },
  {
    id: 7, name: 'project_motion_style', sql: `
ALTER TABLE projects ADD COLUMN mg_style TEXT;`,
  },
  {
    id: 8, name: 'scene_render_hint_and_clip_kind', sql: `
ALTER TABLE scenes ADD COLUMN render TEXT;   -- 기획서의 구성 힌트: 'video'(재연·분위기·인물 장면) | 'motion'
ALTER TABLE clips ADD COLUMN kind TEXT;      -- 실제 구성: 'video'(Seedance 등 영상 생성) | 'motion'(모션그래픽)`,
  },
  {
    id: 9, name: 'scene_character_voice', sql: `
ALTER TABLE scenes ADD COLUMN voice TEXT;    -- 인물 대사 씬의 목소리 키(child_f·young_f·mid_f·child_m·young_m·mid_m) — 기획이 정함`,
  },
  {
    id: 10, name: 'asset_requests', sql: `
ALTER TABLE scenes ADD COLUMN needs_json TEXT NOT NULL DEFAULT '[]';           -- 기획이 요청한 이미지 목록 [{id, role, label, why, required, asset_id, skipped}]
ALTER TABLE projects ADD COLUMN ask_assets INTEGER NOT NULL DEFAULT 0;          -- 1이면 기획 후 필요한 이미지를 사용자에게 먼저 요청
ALTER TABLE projects ADD COLUMN assets_confirmed INTEGER NOT NULL DEFAULT 0;    -- 1이면 요청 단계를 마쳤다(올렸거나 건너뜀)`,
  },
  {
    id: 11, name: 'multi_motion_styles', sql: `
ALTER TABLE projects ADD COLUMN mg_styles TEXT;   -- 고른 모션그래픽 스타일 slug 목록(쉼표 구분). 첫 번째가 mg_style 과 같다
ALTER TABLE scenes ADD COLUMN mg_style TEXT;      -- 씬마다 배정된 모션그래픽 스타일(없으면 프로젝트의 mg_style)`,
  },
  {
    id: 12, name: 'video_usage_credits', sql: `
ALTER TABLE video_usage ADD COLUMN credits INTEGER;   -- 요청할 때의 단가로 계산한 크레딧. NULL = 720p 시절 기록(초당 30)`,
  },
  {
    id: 13, name: 'scene_direction_notes', sql: `
ALTER TABLE scenes ADD COLUMN direction_ids TEXT NOT NULL DEFAULT '[]';   -- 이 장면의 연출 근거가 된 지식베이스 노트 id`,
  },
];
