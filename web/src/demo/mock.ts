// 데모 모드 — 서버 없이 화면 흐름을 보여 주기 위한 가짜 API. (VITE_DEMO=1 로 빌드할 때만 쓰인다)
// 샘플 데이터(fixtures.json)는 실제로 만들어 둔 훈민정음 영상 프로젝트에서 뽑았다 (scripts/build-demo-data.ts).
import { ApiError } from '../api';
import type { ProjectView, Project } from '../types';
import fixtures from './fixtures.json';

export const DEMO = import.meta.env.VITE_DEMO === '1';

const SAMPLES = (fixtures as any).views as ProjectView[];
const META = (fixtures as any).meta;
const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x));
const LS = 'hn-demo-user';
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

// ── 메모리 상태 ──
const store = new Map<number, ProjectView>();
SAMPLES.forEach(v => store.set(v.project.id, clone(v)));
interface Run { t0: number; base: ProjectView }
const runs = new Map<number, Run>();
const renders = new Map<number, number>();   // projectId → 시작 시각
let nextId = 100;

const pad = (n: number) => String(n).padStart(2, '0');
const iso = (ms: number) => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; };   // 화면이 Date.parse로 읽으므로 현지 시각으로 쓴다
const user = () => { try { const j = localStorage.getItem(LS); return j ? JSON.parse(j) : null; } catch { return null; } };

// 새 프로젝트: 샘플 1번을 복제 (id 충돌을 피하려고 씬·클립 id를 프로젝트별로 옮긴다)
function cloneSample(pid: number, over: Partial<Project>): ProjectView {
  const v = clone(SAMPLES[0]); const off = pid * 1000;
  v.project = { ...v.project, ...over, id: pid };
  v.scenes = v.scenes.map(s => ({ ...s, id: s.id + off }));
  v.clips = v.clips.map(c => ({ ...c, id: c.id + off, scene_id: c.scene_id + off, takes: [] }));
  if (v.timeline) v.timeline.items = v.timeline.items.map(it => ({ ...it, clipId: it.clipId + off }));
  return v;
}

// 기획만 끝난 상태(plan_ready) — 샘플 씬에 방식·목소리·필요한 이미지 요청을 붙이고, 음성·영상은 아직 없다
function plannedView(pid: number, over: Partial<Project>): ProjectView {
  const v = cloneSample(pid, over);
  v.project = { ...v.project, status: 'plan_ready', stage: null, running: false, export_url: null, started_at: null, finished_at: null };
  v.timeline = null; v.render = null; v.assets = []; v.events = [];
  v.clips = v.clips.map(c => ({ ...c, tts_status: 'pending', prompt_status: 'pending', video_status: 'pending', tts_url: null, video_url: null, duration_ms: null, alignment_json: null, busy: false, kind: null }));
  const need = (id: string, role: string, label: string, why: string, required: boolean) => ({ id, role, label, why, required, asset_id: null, skipped: false });
  v.scenes = v.scenes.map((s, i) => ({ ...s, render: i === 1 ? 'video' : 'motion', voice: i === 1 ? 'mid_m' : 'none', mode: i === 1 ? 'character' : 'narration',
    needs: i === 0 ? [need('n1', 'artifact', '한글 서예 작품 이미지 — 먹으로 쓴 훈민정음 글자', '장면의 핵심이 먹으로 번지며 나타나는 서예 이미지이기 때문입니다.', true)]
      : i === 1 ? [need('n1', 'person', '세종 어진 — 얼굴과 곤룡포가 잘 보이는 정면 이미지', '장면 내내 세종의 얼굴과 복식이 같아야 해서요.', true), need('n2', 'artifact', '훈민정음 해례본 — 표지가 보이는 사진', '마지막에 들어 보이는 책의 글자와 모양이 실제와 같아야 해서요.', true), need('n3', 'background', '조선 궁궐 서재 내부 — 촛불 조명', '야근하는 공간을 시대에 맞게 꾸미면 좋아요.', false)]
      : [need('n1', 'artifact', '해례본 펼친 면 사진', '창제 원리를 짚을 이미지가 필요해서요.', false)] }));
  return v;
}
const plans = new Map<number, number>();   // projectId → 기획 시작 시각
let nextAsset = 9000;

const SIM = 30;   // 모의 생성에 걸리는 초
const st = (e: number, start: number, dur: number): 'pending' | 'running' | 'done' => e < start ? 'pending' : e < start + dur ? 'running' : 'done';
const LOG: [number, string, string][] = [
  [0.3, 'info', '생성을 시작했습니다 (데모)'], [1.5, 'info', 'Claude가 사료를 읽는 중'], [3.8, 'info', '기획서와 씬 대본을 만들었습니다'],
  [5.5, 'info', '클립 5개로 나누고 내레이션(TTS)을 만드는 중'], [14, 'info', '장면 프롬프트 작성 완료'], [20, 'info', '영상 클립 생성 완료'],
  [22.5, 'info', '타임라인을 조립했습니다'], [24, 'info', 'FFmpeg로 최종 합성을 시작합니다'], [29, 'info', '완료 — 에디터에서 다듬을 수 있어요'],
];

function viewOf(id: number): ProjectView {
  const base = store.get(id); if (!base) throw new ApiError(404, '프로젝트를 찾을 수 없습니다');
  const planAt = plans.get(id);
  if (planAt != null) {
    if (Date.now() - planAt < 4500) { const o = clone(base); o.project = { ...o.project, status: 'running', stage: 'plan', running: true, started_at: iso(planAt) }; o.scenes = []; o.clips = []; return o; }
    plans.delete(id); store.set(id, plannedView(id, { title: base.project.title, topic: base.project.topic, style: base.project.style, mg_style: base.project.mg_style, mg_styles: (base.project as any).mg_styles, aspect: base.project.aspect, target_sec: base.project.target_sec, source_text: base.project.source_text, notes: base.project.notes, created_at: base.project.created_at, ask_assets: 1 } as any));
    return viewOf(id);
  }
  const run = runs.get(id);
  const rn = renders.get(id);
  const out = clone(base);
  if (run) {
    const e = (Date.now() - run.t0) / 1000;
    if (e >= SIM) { runs.delete(id); Object.assign(base, clone(run.base)); base.project.running = false; return viewOf(id); }
    const b = run.base; const p = out.project;
    p.running = true; p.status = 'running'; p.started_at = iso(run.t0); p.finished_at = null; p.export_url = null; p.ready_ms = null;
    p.stage = e < 5 ? 'plan' : e < 22 ? 'generate' : e < 24 ? 'timeline' : 'export';
    if (e < 3.8) { p.synopsis = null; p.script_md = null; out.scenes = []; out.clips = []; out.timeline = null; }
    else {
      out.timeline = e >= 22.5 ? b.timeline : null;
      out.clips = b.clips.map((c, i) => {
        const t = 5.5 + i * 1.1, pr = t + 1.4, vd = pr + 1.2 + i * 0.9;
        const tts = st(e, t, 1.2), prompt = st(e, pr, 1.2), video = st(e, vd, 3.2);
        return { ...c, tts_status: tts, prompt_status: prompt, video_status: video, busy: [tts, prompt, video].includes('running'),
          tts_url: tts === 'done' ? c.tts_url : null, video_url: video === 'done' ? c.video_url : null, duration_ms: tts === 'done' ? c.duration_ms : null };
      });
    }
    out.events = LOG.filter(l => l[0] <= e).map((l, i) => ({ id: i + 1, clip_id: null, level: l[1], message: l[2], ts: iso(run.t0 + l[0] * 1000) }));
    { const cu = e > 4 ? 0.11 : 0.02, tc = e > 8 ? 540 : 0, vs = e > 20 ? 8 : 0; out.cost = { claude_usd: cu, tts_chars: tc, video_sec: vs, claude_by: [{ purpose: 'plan', usd: 0.06, calls: 1 }, { purpose: 'motion', usd: cu - 0.06 > 0 ? cu - 0.06 : 0.02, calls: 3 }], tts_usd: tc / 1000 * 0.2, video_usd: vs * 0.2, video_credits: Math.round(vs * 20), total_usd: cu + tc / 1000 * 0.2 + vs * 0.2 }; }
    if (e >= 24) out.render = { status: 'running', progress: Math.min(99, Math.round((e - 24) / 5 * 100)), url: null };
  } else if (rn) {
    const pr = Math.min(100, Math.round((Date.now() - rn) / 4000 * 100));
    out.render = pr >= 100 ? { status: 'done', progress: 100, url: base.project.export_url } : { status: 'running', progress: pr, url: null };
  }
  return out;
}

const listItem = (v: ProjectView): Project => ({ ...v.project, clip_count: v.clips.length, owner_email: user()?.email ?? 'demo@historynow.app' });

const credits = () => ({
  keys: { anthropic: true, elevenlabs: true, runway: true },
  claude: { remaining: 48.2, spent: 1.8, model: 'claude-sonnet' },
  elevenlabs: { remaining: 82400, tier: 'creator' }, runway: { credits: 5470, usedToday: 0, dailyCap: 2000 },
});

const USERS = () => {
  const me = user();
  return [
    { id: 1, email: me?.email || 'demo@historynow.app', name: me?.name || '데모 관리자', role: 'admin', disabled: false, projects: store.size, createdAt: '2026-10-17 14:00:00', lastLoginAt: iso(Date.now()), usage: { claudeUsd: 1.8, videoSec: 92, ttsChars: 1860 } },
    { id: 2, email: 'student@historynow.app', name: '팀원 예시', role: 'user', disabled: false, projects: 1, createdAt: '2026-11-02 10:12:00', lastLoginAt: '2026-11-25 09:40:00', usage: { claudeUsd: 0.4, videoSec: 30, ttsChars: 520 } },
  ];
};
const AUDIT = () => [
  ['auth.login', 'user', '1'], ['project.create', 'project', '1'], ['pipeline.run', 'project', '1'], ['render.start', 'project', '1'], ['project.create', 'project', '2'], ['pipeline.run', 'project', '2'], ['render.start', 'project', '2'], ['admin.user_create', 'user', '2'],
].map(([action, tt, tid], i) => ({ id: 8 - i, ts: iso(Date.now() - i * 3_600_000 * 5), user_email: 'demo@historynow.app', action, target_type: tt, target_id: tid, ip: '203.0.113.7', detail: null }));

function findClip(cid: number): ProjectView | null { for (const v of store.values()) if (v.clips.some(c => c.id === cid)) return v; return null; }

// 생성 시작(모의) — 진행 화면의 단계 시뮬레이션을 돌린다
function startSim(id: number, v: ProjectView) {
  const tpl = cloneSample(id, {}); tpl.project = { ...tpl.project, title: v.project.title, topic: v.project.topic, style: v.project.style, mg_style: v.project.mg_style, mg_styles: v.project.mg_styles, source_text: v.project.source_text, status: 'done', created_at: v.project.created_at, ask_assets: 1 } as any;
  tpl.project.export_url = SAMPLES[0].project.export_url;
  tpl.scenes = v.scenes; tpl.assets = v.assets;
  tpl.clips = tpl.clips.map(c => ({ ...c, kind: v.scenes.find(s => s.id === c.scene_id)?.render === 'video' ? 'video' : 'motion' }));
  runs.set(id, { t0: Date.now(), base: tpl }); return viewOf(id);
}
async function uploadAssets(id: number, v: ProjectView, form: FormData) {
  const files = form.getAll('files') as File[], roles = form.getAll('roles').map(String), notes = form.getAll('notes').map(String);
  const ids: number[] = [];
  files.forEach((f, i) => { const aid = nextAsset++; ids.push(aid); v.assets.push({ id: aid, role: roles[i] || 'other', filename: f.name, mime: f.type, note: notes[i] || '', url: URL.createObjectURL(f) } as any); });
  return { ...viewOf(id), upload: { saved: ids.length, duplicates: 0, ids } };
}

export async function demoApi(method: string, url: string, body?: any): Promise<any> {
  await sleep(120);
  const [pathRaw, qs] = url.split('?'); const path = pathRaw; const sp = new URLSearchParams(qs || '');
  const m = (re: RegExp) => path.match(re);
  const me = user();
  const needAuth = () => { if (!me) throw new ApiError(401, '로그인이 필요합니다', 'unauthorized'); };

  // ── 인증 ──
  if (path === '/api/auth/status') return { authRequired: true, allowSignup: true, firstUser: false };
  if (path === '/api/auth/me') { needAuth(); return { user: me }; }
  if (path === '/api/auth/login' || path === '/api/auth/signup') {
    const email = (body?.email || 'demo@historynow.app').trim();
    const u = { id: 1, email, name: body?.name || email.split('@')[0] || '데모', role: 'admin' };
    try { localStorage.setItem(LS, JSON.stringify(u)); } catch { /* 저장이 막혀도 메모리 없이 진행할 수 없으니 무시 */ }
    return { user: u };
  }
  if (path === '/api/auth/logout') { try { localStorage.removeItem(LS); } catch { /* */ } return {}; }
  needAuth();

  if (path === '/api/meta') return META;
  if (path === '/api/health' || path === '/api/credits') return credits();

  // ── 프로젝트 ──
  if (path === '/api/projects' && method === 'GET') {
    const q = (sp.get('q') || '').toLowerCase(), status = sp.get('status') || '', sort = sp.get('sort') || 'newest';
    const page = +(sp.get('page') || 1), size = +(sp.get('pageSize') || 12);
    const all = [...store.keys()].map(viewOf).map(listItem);
    const counts: Record<string, number> = {}; all.forEach(p => { counts[p.status] = (counts[p.status] || 0) + 1; });
    let items = all.filter(p => (!q || (p.title + p.topic).toLowerCase().includes(q)) && (!status || p.status === status));
    items.sort((a, b) => sort === 'title' ? a.title.localeCompare(b.title) : sort === 'oldest' ? a.id - b.id : b.id - a.id);
    return { items: items.slice((page - 1) * size, page * size), total: items.length, page, pageSize: size, counts };
  }
  if (path === '/api/projects' && method === 'POST') {
    const id = nextId++;
    const topic = (body?.topic || '새 영상').trim();
    const v = cloneSample(id, { title: (body?.title || topic).trim(), topic, style: body?.style || 'real', mg_style: body?.mg_style ?? null, mg_styles: body?.mg_styles ?? null, aspect: body?.aspect || '16:9', target_sec: body?.target_sec || 60, status: 'draft', gen_mode: 'full', ask_assets: 1, notes: body?.notes || '', stage: null, running: false, started_at: null, finished_at: null, created_at: iso(Date.now()), export_url: null, source_text: body?.source_text || '' });
    store.set(id, v); return viewOf(id);
  }
  let r: RegExpMatchArray | null;
  if ((r = m(/^\/api\/projects\/(\d+)$/))) {
    const id = +r[1];
    if (method === 'DELETE') { store.delete(id); runs.delete(id); return {}; }
    if (method === 'PUT' && store.has(id)) { const pr = store.get(id)!.project as any; for (const k of ['title', 'topic', 'source_text', 'notes', 'style', 'aspect', 'audience', 'perspective', 'voice_id', 'character_voice_id', 'mg_style', 'mg_styles', 'target_sec']) if (body?.[k] !== undefined) pr[k] = body[k]; }
    return viewOf(id);
  }
  if ((r = m(/^\/api\/projects\/(\d+)\/(\w+)(?:\/(\w+))?$/))) {
    const id = +r[1], act = r[2] + (r[3] ? '/' + r[3] : '');
    const v = store.get(id); if (!v) throw new ApiError(404, '프로젝트를 찾을 수 없습니다');
    if (act === 'plan') { plans.set(id, Date.now()); return viewOf(id); }
    if (act === 'assets/confirm') { v.project.assets_confirmed = 1; return startSim(id, v); }
    if (act === 'upload') { return await uploadAssets(id, v, body); }
    if (act === 'run') {
      return startSim(id, v);
    }
    if (act === 'stop') { runs.delete(id); v.project.status = 'stopped'; v.project.running = false; return viewOf(id); }
    if (act === 'duplicate') { const nid = nextId++; const d = clone(v); d.project.id = nid; d.project.title += ' (복제)'; d.project.created_at = iso(Date.now()); d.clips = d.clips.map(c => ({ ...c, id: c.id + nid * 1000, scene_id: c.scene_id + nid * 1000 })); d.scenes = d.scenes.map(s => ({ ...s, id: s.id + nid * 1000 })); if (d.timeline) d.timeline.items = d.timeline.items.map(it => ({ ...it, clipId: it.clipId + nid * 1000 })); store.set(nid, d); return viewOf(nid); }
    if (act === 'open-folder') return { dir: '(데모에서는 폴더를 열지 않습니다)' };
    if (act === 'script') { v.project.script_md = body?.md ?? v.project.script_md; return viewOf(id); }
    if (act === 'timeline' && method === 'PUT') { v.timeline = body?.timeline ?? v.timeline; return viewOf(id); }
    if (act === 'timeline/sync') { v.timeline = clone(SAMPLES[0].timeline); if (v.timeline) v.timeline.items = v.timeline.items.map(it => ({ ...it, clipId: it.clipId + (v.project.id === SAMPLES[0].project.id ? 0 : id * 1000) })); return viewOf(id); }
    if (act === 'render') { if (body?.timeline) v.timeline = body.timeline; renders.set(id, Date.now()); return viewOf(id); }
    return viewOf(id);
  }
  if ((r = m(/^\/api\/clips\/(\d+)(?:\/(\w+))?$/))) {
    const cid = +r[1], sub = r[2]; const v = findClip(cid); if (!v) throw new ApiError(404, '클립을 찾을 수 없습니다');
    if (!sub && body) Object.assign(v.clips.find(c => c.id === cid)!, body);
    return viewOf(v.project.id);
  }
  if ((r = m(/^\/api\/scenes\/(\d+)\/needs\/(\w+)\/(upload|skip)$/))) {
    for (const v of store.values()) {
      const sc = v.scenes.find(s => s.id === +r![1]); if (!sc) continue;
      const need = (sc.needs || []).find(n => n.id === r![2]); if (!need) throw new ApiError(404, '이미지 요청을 찾을 수 없습니다');
      if (r[3] === 'skip') { need.skipped = !!body?.skip; if (need.skipped) need.asset_id = null; }
      else {
        const f = (body as FormData).getAll('files')[0] as File; if (!f) throw new ApiError(400, '파일이 없습니다');
        const aid = nextAsset++; v.assets.push({ id: aid, role: need.role, filename: f.name, mime: f.type, note: need.label, url: URL.createObjectURL(f) } as any);
        sc.asset_ids = [...sc.asset_ids, aid]; need.asset_id = aid; need.skipped = false;
      }
      return viewOf(v.project.id);
    }
    throw new ApiError(404, '씬을 찾을 수 없습니다');
  }
  if ((r = m(/^\/api\/scenes\/(\d+)$/)) && method === 'PUT') {
    for (const v of store.values()) {
      const sc = v.scenes.find(s => s.id === +r![1]); if (!sc) continue;
      for (const k of ['title', 'visual', 'summary', 'speaker', 'mode', 'render', 'voice', 'text', 'asset_ids']) if (body?.[k] !== undefined) (sc as any)[k] = body[k];
      if (body?.text !== undefined) { const c = v.clips.find(x => x.scene_id === sc.id); if (c) c.text = body.text; }
      return viewOf(v.project.id);
    }
    throw new ApiError(404, '씬을 찾을 수 없습니다');
  }
  if ((r = m(/^\/api\/scenes\/(\d+)\/(\w+)$/))) { for (const v of store.values()) if (v.scenes.some(s => s.id === +r![1])) return viewOf(v.project.id); return {}; }
  if ((r = m(/^\/api\/assets\/(\d+)$/))) { for (const v of store.values()) { const a = v.assets.find(x => x.id === +r![1]); if (a) { if (body?.role) a.role = body.role; if (body?.note !== undefined) a.note = body.note; return viewOf(v.project.id); } } return {}; }

  // ── 관리자 ──
  if (path === '/api/admin/stats') {
    const byStatus: Record<string, number> = {}; [...store.values()].forEach(v => { const s = viewOf(v.project.id).project.status; byStatus[s] = (byStatus[s] || 0) + 1; });
    return { users: 2, activeSessions: 1, projects: store.size, projectsByStatus: byStatus, runningPipelines: runs.size, runningRenders: renders.size ? 0 : 0, diskBytes: 8_400_000, usage: { claudeUsd: 2.2, claudeCalls: 14, ttsChars: 2380, videoSec: 122 } };
  }
  if (path === '/api/admin/users' && method === 'GET') return USERS();
  if (path === '/api/admin/users') return {};
  if (path.startsWith('/api/admin/users/')) return {};
  if (path === '/api/admin/audit') { const a = AUDIT(); const lim = +(sp.get('limit') || 15), off = +(sp.get('offset') || 0), act = sp.get('action') || ''; const f = a.filter(x => x.action.startsWith(act)); return { items: f.slice(off, off + lim), total: f.length }; }
  return {};
}
