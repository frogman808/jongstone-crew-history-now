// API 통합 테스트 — 실제 HTTP 서버를 임의 포트로 띄워 인증·권한·검증·업로드·스트림·운영 엔드포인트를 확인한다
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createApp, type App } from '../app.ts';

const { insert, q, setProject } = await import('../db.ts');

let app: App, base = '';
const rnd = () => Math.random().toString(36).slice(2, 8);

// 쿠키를 들고 다니는 작은 HTTP 클라이언트
function client() {
  let cookie = '';
  const call = async (method: string, path: string, body?: unknown, extra: { headers?: Record<string, string>; form?: FormData; baseUrl?: string } = {}) => {
    const headers: Record<string, string> = { ...(cookie ? { cookie } : {}), ...extra.headers };
    let payload: any = undefined;
    if (extra.form) payload = extra.form; else if (body !== undefined) { headers['content-type'] = 'application/json'; payload = JSON.stringify(body); }
    const res = await fetch((extra.baseUrl ?? base) + path, { method, headers, body: payload });
    const set = res.headers.getSetCookie?.() ?? [];
    for (const c of set) { const kv = c.split(';')[0]; if (kv.endsWith('=')) cookie = ''; else cookie = kv; }
    const text = await res.text();
    let json: any = null; try { json = JSON.parse(text); } catch { /* 텍스트 응답 */ }
    return { status: res.status, json, text, headers: res.headers };
  };
  return { call, get cookie() { return cookie; } };
}

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const pngForm = (name = 'a.png', bytes: Buffer = PNG, type = 'image/png') => {
  const fd = new FormData(); fd.append('files', new Blob([new Uint8Array(bytes)], { type }), name); fd.append('roles', 'background'); fd.append('notes', '테스트 사진'); return fd;
};

before(async () => { app = createApp({ settings: { rateLimit: { authPerMin: 1000, apiPerMin: 100_000 } } }); base = `http://127.0.0.1:${await app.listen(0, '127.0.0.1')}`; });
after(async () => { await app.close(500); });

const admin = client(), alice = client(), bob = client();
const creds = { admin: `admin-${rnd()}@test.kr`, alice: `alice-${rnd()}@test.kr`, bob: `bob-${rnd()}@test.kr`, pw: 'pass-word-1' };
let aliceProject = 0;

test('운영 엔드포인트: 생존·준비 확인은 로그인 없이, 명세와 문서도 공개', async () => {
  const c = client();
  assert.equal((await c.call('GET', '/api/healthz')).json.status, 'ok');
  const ready = await c.call('GET', '/api/readyz');
  assert.equal(ready.status, 200, ready.text); assert.equal(ready.json.checks.database.ok, true); assert.equal(ready.json.checks.migrations.ok, true);
  const spec = (await c.call('GET', '/api/openapi.json')).json;
  assert.ok(spec.paths['/api/projects'].post && spec.paths['/api/projects/{id}/stream'].get && spec.paths['/api/auth/login'].post);
  const docs = await c.call('GET', '/api/docs');
  assert.match(docs.headers.get('content-type')!, /text\/html/); assert.match(docs.text, /\/api\/projects/);
  const r = await c.call('GET', '/api/healthz', undefined, { headers: { 'x-request-id': 'my-trace-id-0001' } });
  assert.equal(r.headers.get('x-request-id'), 'my-trace-id-0001'); assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
});

test('인증: 로그인 없이는 보호된 API가 401, 없는 API는 404, 잘못된 메서드는 405', async () => {
  const c = client();
  const r = await c.call('GET', '/api/projects');
  assert.equal(r.status, 401); assert.equal(r.json.code, 'unauthorized'); assert.ok(r.json.requestId);
  assert.equal((await c.call('GET', '/api/nothing-here')).status, 404);
  const m = await c.call('DELETE', '/api/auth/me'); assert.equal(m.status, 405); assert.match(m.headers.get('allow')!, /GET/);
  assert.equal((await c.call('GET', '/api/auth/me')).status, 401);
  assert.equal((await c.call('GET', '/api/auth/status')).json.authRequired, true);
});

test('가입: 첫 가입자는 관리자, 이후는 일반 사용자 · 약한 비밀번호/중복/형식 오류 거절', async () => {
  const a = await admin.call('POST', '/api/auth/signup', { email: creds.admin, password: creds.pw, name: '관리자' });
  assert.equal(a.status, 201, a.text); assert.equal(a.json.user.role, 'admin'); assert.match(admin.cookie, /^hvs_sid=/);
  assert.match(a.headers.getSetCookie().join(';'), /HttpOnly/i); assert.match(a.headers.getSetCookie().join(';'), /SameSite=Lax/i);
  const u = await alice.call('POST', '/api/auth/signup', { email: creds.alice, password: creds.pw }); assert.equal(u.json.user.role, 'user');
  await bob.call('POST', '/api/auth/signup', { email: creds.bob, password: creds.pw });
  const c = client();
  assert.equal((await c.call('POST', '/api/auth/signup', { email: creds.alice, password: creds.pw })).status, 409);
  assert.equal((await c.call('POST', '/api/auth/signup', { email: `x-${rnd()}@test.kr`, password: 'short' })).status, 400);
  assert.equal((await c.call('POST', '/api/auth/signup', { email: 'not-an-email', password: creds.pw })).status, 400);
  assert.equal((await alice.call('GET', '/api/auth/status')).json.firstUser, false);
});

test('로그인: 틀린 비밀번호와 없는 계정은 같은 메시지, 성공하면 세션 쿠키로 내 정보 조회', async () => {
  const c = client();
  const wrong = await c.call('POST', '/api/auth/login', { email: creds.alice, password: 'wrong-pass-1' });
  const none = await c.call('POST', '/api/auth/login', { email: 'nobody@test.kr', password: 'wrong-pass-1' });
  assert.equal(wrong.status, 401); assert.equal(none.status, 401); assert.equal(wrong.json.error, none.json.error);
  const ok = await c.call('POST', '/api/auth/login', { email: creds.alice.toUpperCase(), password: creds.pw });   // 이메일은 대소문자 무시
  assert.equal(ok.status, 200, ok.text);
  const me = await c.call('GET', '/api/auth/me'); assert.equal(me.json.user.email, creds.alice);
  const bearer = await client().call('GET', '/api/auth/me', undefined, { headers: { authorization: `Bearer ${ok.json.token}` } });   // API 클라이언트용 토큰
  assert.equal(bearer.status, 200);
});

test('프로젝트: 만든 사람만 볼 수 있다 — 남의 프로젝트는 404, 목록에도 안 나오고, 관리자는 전부 본다', async () => {
  const created = await alice.call('POST', '/api/projects', { topic: '훈민정음 창제', source_text: '세종은 1443년 훈민정음을 창제하였다. '.repeat(5), style: 'real', target_sec: 90 });
  assert.equal(created.status, 201, created.text); aliceProject = created.json.project.id;
  assert.equal(created.json.project.user_id !== null, true);
  assert.equal((await bob.call('GET', `/api/projects/${aliceProject}`)).status, 404);
  assert.equal((await bob.call('DELETE', `/api/projects/${aliceProject}`)).status, 404);
  assert.equal((await bob.call('PUT', `/api/projects/${aliceProject}`, { title: '탈취' })).status, 404);
  assert.equal((await bob.call('GET', `/api/projects/${aliceProject}/stream`)).status, 404);
  assert.equal((await bob.call('GET', '/api/projects')).json.total, 0);
  assert.equal((await alice.call('GET', '/api/projects')).json.items.some((p: any) => p.id === aliceProject), true);
  assert.equal((await admin.call('GET', `/api/projects/${aliceProject}`)).status, 200);
});

test('프로젝트 목록: 검색·상태 필터·정렬·페이지·상태별 개수', async () => {
  const c = client(); const email = `lister-${rnd()}@test.kr`;
  await c.call('POST', '/api/auth/signup', { email, password: creds.pw });
  for (const t of ['가야 철기 문화', '고려 청자', '조선 한글', '조선 백자']) await c.call('POST', '/api/projects', { topic: t, source_text: '내용 '.repeat(20) });
  const first = (await c.call('GET', '/api/projects')).json.items[0];
  setProject(first.id, { status: 'done' });
  const all = (await c.call('GET', '/api/projects?pageSize=2&page=2')).json;
  assert.equal(all.total, 4); assert.equal(all.items.length, 2); assert.equal(all.pageSize, 2);
  assert.equal((await c.call('GET', `/api/projects?q=${encodeURIComponent('조선')}`)).json.total, 2);
  assert.equal((await c.call('GET', '/api/projects?status=done')).json.total, 1);
  assert.deepEqual((await c.call('GET', '/api/projects')).json.counts, { draft: 3, done: 1 });
  const byTitle = (await c.call('GET', '/api/projects?sort=title')).json.items.map((p: any) => p.topic);
  assert.deepEqual(byTitle, [...byTitle].sort((a, b) => a.localeCompare(b)));
  assert.equal((await c.call('GET', '/api/projects?sort=oldest')).json.items[0].topic, '가야 철기 문화');
});

test('검증: 잘못된 입력은 400과 항목별 사유, 알 수 없는 필드는 무시, 너무 큰 본문은 413', async () => {
  const bad = await alice.call('POST', '/api/projects', { style: 'bogus', target_sec: 5, aspect: '4:3' });
  assert.equal(bad.status, 400); assert.ok(bad.json.details.errors.length >= 3);
  assert.equal((await alice.call('PUT', `/api/projects/${aliceProject}`, { title: '새 제목', user_id: 999, export_path: '/etc/passwd' })).json.project.user_id !== 999, true);
  assert.equal(q.project(aliceProject)!.export_path, null);
  const broken = await fetch(base + '/api/projects', { method: 'POST', headers: { 'content-type': 'application/json', cookie: alice.cookie }, body: '{not json' });
  assert.equal(broken.status, 400);
  const small = createApp({ settings: { maxJsonKb: 16 } }); const port = await small.listen(0, '127.0.0.1');
  try {
    const c = client(); await c.call('POST', '/api/auth/login', { email: creds.alice, password: creds.pw }, { baseUrl: `http://127.0.0.1:${port}` });
    const huge = await c.call('POST', '/api/projects', { notes: 'x'.repeat(20_000) }, { baseUrl: `http://127.0.0.1:${port}` });
    assert.equal(huge.status, 413);
  } finally { await small.close(200); }
});

test('업로드: 형식·크기 검사, 같은 파일은 한 번만 저장, 남의 프로젝트에는 못 올린다', async () => {
  const ok = await alice.call('POST', `/api/projects/${aliceProject}/upload`, undefined, { form: pngForm() });
  assert.equal(ok.status, 200, ok.text); assert.equal(ok.json.upload.saved, 1); assert.equal(ok.json.assets.length, 1);
  assert.equal(ok.json.assets[0].path, undefined, '서버 내부 경로는 노출하지 않는다'); assert.match(ok.json.assets[0].url, /^\/media\/assets\//);
  const dup = await alice.call('POST', `/api/projects/${aliceProject}/upload`, undefined, { form: pngForm('same-bytes.png') });
  assert.equal(dup.json.upload.duplicates, 1); assert.equal(dup.json.assets.length, 1);
  const pdf = await alice.call('POST', `/api/projects/${aliceProject}/upload`, undefined, { form: pngForm('x.pdf', Buffer.from('%PDF-1.4'), 'application/pdf') });
  assert.equal(pdf.status, 400); assert.match(pdf.json.error, /지원하지 않는/);
  assert.equal((await bob.call('POST', `/api/projects/${aliceProject}/upload`, undefined, { form: pngForm('b.png', Buffer.concat([PNG, Buffer.from('b')])) })).status, 404);
  const tiny = createApp({ settings: { maxUploadMb: 1 } }); const port = await tiny.listen(0, '127.0.0.1');
  try {
    const c = client(); await c.call('POST', '/api/auth/login', { email: creds.alice, password: creds.pw }, { baseUrl: `http://127.0.0.1:${port}` });
    const big = await c.call('POST', `/api/projects/${aliceProject}/upload`, undefined, { form: pngForm('big.png', Buffer.alloc(1.5 * 1024 * 1024, 7)), baseUrl: `http://127.0.0.1:${port}` });
    assert.equal(big.status, 413);
  } finally { await tiny.close(200); }
});

test('미디어: 로그인한 주인만 받을 수 있고 Range(영상 탐색)를 지원한다', async () => {
  const url = (await alice.call('GET', `/api/projects/${aliceProject}`)).json.assets[0].url as string;
  assert.equal((await client().call('GET', url)).status, 401);
  assert.equal((await bob.call('GET', url)).status, 404);
  const full = await fetch(base + url, { headers: { cookie: alice.cookie } });
  assert.equal(full.status, 200); assert.equal(full.headers.get('accept-ranges'), 'bytes'); assert.equal((await full.arrayBuffer()).byteLength, PNG.length);
  const part = await fetch(base + url, { headers: { cookie: alice.cookie, range: 'bytes=0-9' } });
  assert.equal(part.status, 206); assert.equal((await part.arrayBuffer()).byteLength, 10);
  for (const evil of ['/media/..%2Fpipeline.db', '/media/assets/..%2F..%2Fpipeline.db', '/media/%2E%2E%2F%2E%2E%2Fetc/passwd']) assert.equal((await fetch(base + evil, { headers: { cookie: admin.cookie } })).status, 404, `${evil}: 저장소 밖으로 나가는 경로는 막는다`);
});

test('타임라인: 형식 검증, 다른 프로젝트의 클립은 끼워 넣을 수 없다', async () => {
  const scene = insert('scenes', { project_id: aliceProject, ord: 1, title: '씬1', text: '글' });
  const mine = insert('clips', { project_id: aliceProject, scene_id: scene, seq: 1, text: '내 클립' });
  const other = insert('projects', { topic: 'other' }); const oScene = insert('scenes', { project_id: other, ord: 1, title: 'x', text: 'x' });
  const theirs = insert('clips', { project_id: other, scene_id: oScene, seq: 1, text: '남의 클립' });
  const item = (clipId: number, extra: object = {}) => ({ id: `i${clipId}`, clipId, takeId: null, in: 0, out: 3, transition: 'cut', subtitle: null, volume: 1, ...extra });
  const tl = (items: any[]) => ({ timeline: { version: 1, items, settings: { burnSubtitles: true, subtitleScale: 1, fadeSec: 0.4 } } });
  assert.equal((await alice.call('PUT', `/api/projects/${aliceProject}/timeline`, tl([item(mine)]))).status, 200);
  const evil = await alice.call('PUT', `/api/projects/${aliceProject}/timeline`, tl([item(theirs)]));
  assert.equal(evil.status, 400); assert.match(evil.json.error, /이 프로젝트의 클립이 아닙니다/);
  assert.equal((await alice.call('PUT', `/api/projects/${aliceProject}/timeline`, tl([item(mine, { transition: 'wipe' })]))).status, 400);
  assert.equal((await alice.call('PUT', `/api/projects/${aliceProject}/timeline`, tl([item(mine, { in: 3, out: 3 })]))).status, 400);
  assert.equal((await alice.call('PUT', `/api/projects/${aliceProject}/timeline`, tl([item(mine, { volume: 9 })]))).status, 400);
  assert.equal((await alice.call('PUT', `/api/projects/${aliceProject}/timeline`, tl([item(mine, { audioOffset: 1.5 })]))).status, 200);
  assert.equal(JSON.parse(q.timeline(aliceProject)!.json).items[0].audioOffset, 1.5);
});

test('복제: 같은 사료·설정·사진으로 새 프로젝트 (씬·클립은 비움)', async () => {
  const r = await alice.call('POST', `/api/projects/${aliceProject}/duplicate`);
  assert.equal(r.status, 201, r.text);
  assert.match(r.json.project.title, /\(복사\)$/); assert.equal(r.json.assets.length, 1); assert.equal(r.json.scenes.length, 0);
  assert.notEqual(r.json.assets[0].url, (await alice.call('GET', `/api/projects/${aliceProject}`)).json.assets[0].url);
  assert.equal((await bob.call('POST', `/api/projects/${aliceProject}/duplicate`)).status, 404);
});

test('진행 스트림(SSE): 연결되면 ready, 프로젝트 상태가 바뀌면 change 이벤트를 받는다', async () => {
  const ac = new AbortController();
  const res = await fetch(`${base}/api/projects/${aliceProject}/stream`, { headers: { cookie: alice.cookie }, signal: ac.signal });
  assert.equal(res.status, 200); assert.match(res.headers.get('content-type')!, /text\/event-stream/);
  const reader = res.body!.getReader(); const dec = new TextDecoder(); let buf = '';
  const waitFor = async (event: string, ms = 4000) => {
    const t0 = Date.now();
    while (!new RegExp(`event: ${event}\\n`).test(buf)) {
      if (Date.now() - t0 > ms) throw new Error(`${event} 이벤트를 받지 못함: ${buf}`);
      const { value, done } = await Promise.race([reader.read(), new Promise<never>((_, rej) => setTimeout(() => rej(new Error('read timeout')), ms))]);
      if (done) break; buf += dec.decode(value);
    }
  };
  try {
    await waitFor('ready');
    setProject(aliceProject, { status: 'running', stage: 'plan' });
    await waitFor('change');
    assert.match(buf, /event: change\ndata: \{"sig":"running\|plan/);
  } finally { ac.abort(); setProject(aliceProject, { status: 'draft', stage: null }); }
});

test('로그아웃: 세션이 폐기되어 같은 쿠키로는 더 못 쓴다 / 비밀번호를 바꾸면 다른 기기 로그인이 끊긴다', async () => {
  const phone = client(), laptop = client(); const email = `multi-${rnd()}@test.kr`;
  await phone.call('POST', '/api/auth/signup', { email, password: creds.pw });
  await laptop.call('POST', '/api/auth/login', { email, password: creds.pw });
  assert.equal((await phone.call('GET', '/api/auth/sessions')).json.length, 2);
  const saved = phone.cookie;
  assert.equal((await laptop.call('POST', '/api/auth/password', { current: 'bad-pass-123', next: 'new-pass-123' })).status, 401);
  assert.equal((await laptop.call('POST', '/api/auth/password', { current: creds.pw, next: 'new-pass-123' })).json.revokedSessions, 1);
  assert.equal((await phone.call('GET', '/api/auth/me')).status, 401, '다른 기기는 로그아웃된다');
  assert.equal((await laptop.call('GET', '/api/auth/me')).status, 200);
  assert.equal((await laptop.call('POST', '/api/auth/logout')).status, 200);
  assert.equal((await client().call('GET', '/api/auth/me', undefined, { headers: { cookie: saved } })).status, 401);
});

test('관리자: 사용자 목록·권한 변경·비활성화·감사 로그·통계 — 일반 사용자는 403', async () => {
  assert.equal((await alice.call('GET', '/api/admin/users')).status, 403);
  assert.equal((await alice.call('GET', '/api/admin/audit')).status, 403);
  assert.equal((await client().call('GET', '/api/admin/stats')).status, 401);
  const list = (await admin.call('GET', '/api/admin/users')).json; const bobRow = list.find((u: any) => u.email === creds.bob);
  assert.ok(list.length >= 3 && bobRow);
  const me = list.find((u: any) => u.email === creds.admin);
  assert.equal((await admin.call('PATCH', `/api/admin/users/${me.id}`, { role: 'user' })).status, 400, '자기 자신은 못 내린다');
  // 관리자가 계정을 만든다: 일반 사용자는 못 만들고, 만든 계정은 바로 로그인할 수 있으며 사용량 항목이 함께 온다
  const made = { email: `made-${rnd()}@test.kr`, pw: 'made-pass-1' };
  assert.equal((await alice.call('POST', '/api/admin/users', { email: made.email, password: made.pw })).status, 403);
  assert.equal((await admin.call('POST', '/api/admin/users', { email: made.email, password: 'short' })).status, 400, '약한 비밀번호');
  const created = await admin.call('POST', '/api/admin/users', { email: made.email, password: made.pw, name: '새 팀원' });
  assert.equal(created.status, 201, created.text); assert.equal(created.json.role, 'user'); assert.deepEqual(created.json.usage, { claudeUsd: 0, videoSec: 0, ttsChars: 0 });
  assert.equal((await admin.call('POST', '/api/admin/users', { email: made.email, password: made.pw })).status, 409, '같은 이메일');
  const fresh = client(); assert.equal((await fresh.call('POST', '/api/auth/login', { email: made.email, password: made.pw })).status, 200);
  assert.equal((await fresh.call('GET', '/api/admin/users')).status, 403);
  assert.ok((await admin.call('GET', '/api/admin/users')).json.every((u: any) => u.usage && typeof u.usage.claudeUsd === 'number'));
  assert.equal((await admin.call('PATCH', `/api/admin/users/${bobRow.id}`, { role: 'admin' })).json.role, 'admin');
  assert.equal((await bob.call('GET', '/api/admin/users')).status, 200);
  await admin.call('PATCH', `/api/admin/users/${bobRow.id}`, { disabled: true });
  assert.equal((await bob.call('GET', '/api/auth/me')).status, 401, '비활성화하면 기존 세션도 끊긴다');
  assert.equal((await client().call('POST', '/api/auth/login', { email: creds.bob, password: creds.pw })).status, 403);
  const audit = (await admin.call('GET', '/api/admin/audit?limit=100')).json;
  const actions = new Set(audit.items.map((a: any) => a.action));
  for (const a of ['auth.signup', 'auth.login', 'auth.login_failed', 'project.create', 'asset.upload', 'admin.user_update']) assert.ok(actions.has(a), `${a} 기록`);
  assert.equal((await admin.call('GET', '/api/admin/audit?action=auth.login_failed')).json.items.every((a: any) => a.action === 'auth.login_failed'), true);
  const stats = (await admin.call('GET', '/api/admin/stats')).json;
  assert.ok(stats.users >= 3 && stats.projects >= 1 && stats.diskBytes > 0 && stats.projectsByStatus.draft >= 1);
});

test('지표: 관리자는 Prometheus 지표를 볼 수 있고 요청이 라우트 패턴별로 집계된다', async () => {
  assert.equal((await alice.call('GET', '/api/metrics')).status, 403);
  await admin.call('GET', `/api/projects/${aliceProject}`);
  const m = await admin.call('GET', '/api/metrics');
  assert.equal(m.status, 200); assert.match(m.headers.get('content-type')!, /text\/plain/);
  assert.match(m.text, /http_requests_total\{method="GET",route="\/api\/projects\/:id",status="200"\} \d+/);
  assert.match(m.text, /hvs_projects_total \d+/); assert.match(m.text, /http_request_duration_seconds_bucket/);
  assert.match(m.text, /process_uptime_seconds/);
});

test('속도 제한: 로그인을 연달아 틀리면 429와 Retry-After', async () => {
  const strict = createApp({ settings: { rateLimit: { authPerMin: 4, apiPerMin: 900 } } }); const port = await strict.listen(0, '127.0.0.1');
  try {
    const c = client(); const codes: number[] = []; let last: any;
    for (let i = 0; i < 6; i++) { last = await c.call('POST', '/api/auth/login', { email: creds.alice, password: 'wrong-pass-9' }, { baseUrl: `http://127.0.0.1:${port}` }); codes.push(last.status); }
    assert.deepEqual(codes, [401, 401, 401, 401, 429, 429]); assert.ok(Number(last.headers.get('retry-after')) >= 1); assert.equal(last.json.code, 'rate_limited');
  } finally { await strict.close(200); }
});

test('보안: 다른 사이트의 Origin에서 온 변경 요청은 403, 허용 목록에 넣으면 CORS 허용', async () => {
  const evil = await alice.call('POST', '/api/projects', { topic: 'x' }, { headers: { origin: 'http://evil.example' } });
  assert.equal(evil.status, 403);
  const same = await alice.call('POST', '/api/projects', { topic: 'x' }, { headers: { origin: base } });
  assert.equal(same.status, 201);
  const cors = createApp({ settings: { corsOrigins: ['http://localhost:5173'] } }); const port = await cors.listen(0, '127.0.0.1');
  try {
    const pre = await fetch(`http://127.0.0.1:${port}/api/projects`, { method: 'OPTIONS', headers: { origin: 'http://localhost:5173' } });
    assert.equal(pre.status, 204); assert.equal(pre.headers.get('access-control-allow-origin'), 'http://localhost:5173'); assert.equal(pre.headers.get('access-control-allow-credentials'), 'true');
    const other = await fetch(`http://127.0.0.1:${port}/api/healthz`, { headers: { origin: 'http://evil.example' } });
    assert.equal(other.headers.get('access-control-allow-origin'), null);
  } finally { await cors.close(200); }
});

test('개발 모드(AUTH_REQUIRED=false): 로그인 없이 쓸 수 있고 로컬 관리자로 처리된다', async () => {
  const dev = createApp({ settings: { authRequired: false } }); const port = await dev.listen(0, '127.0.0.1'); const b = `http://127.0.0.1:${port}`;
  try {
    const c = client();
    const me = await c.call('GET', '/api/auth/me', undefined, { baseUrl: b }); assert.equal(me.json.authRequired, false); assert.equal(me.json.user.role, 'admin');
    assert.equal((await c.call('GET', '/api/projects', undefined, { baseUrl: b })).status, 200);
    assert.equal((await c.call('GET', `/api/projects/${aliceProject}`, undefined, { baseUrl: b })).status, 200);
  } finally { await dev.close(200); }
});

test('삭제: 프로젝트를 지우면 자료 파일과 렌더 이력까지 정리된다', async () => {
  const url = (await alice.call('GET', `/api/projects/${aliceProject}`)).json.assets[0].url as string;
  assert.equal((await alice.call('DELETE', `/api/projects/${aliceProject}`)).status, 200);
  assert.equal((await alice.call('GET', `/api/projects/${aliceProject}`)).status, 404);
  assert.equal((await admin.call('GET', url)).status, 404);
  assert.equal(q.assets(aliceProject).length, 0);
});

// ── 마법사 흐름: 기획만 먼저 → 씬 수정 → 이미지 요청 칸 → 확인하고 생성 시작 ──
test('기획만 먼저 실행하면 plan_ready에서 멈추고, 씬 수정·요청 칸 처리 뒤 이어서 생성한다', async () => {
  const c = client();
  const email = `wiz-${rnd()}@test.kr`;
  let r = await c.call('POST', '/api/auth/signup', { email, password: 'pass-word-1', name: '마법사' });
  assert.ok(r.status === 200 || r.status === 201, r.text);
  r = await c.call('POST', '/api/projects', { topic: '마법사 시험', gen_mode: 'offline', ask_assets: 1, source_text: '세종은 1443년 훈민정음을 창제하였다. 훈민정음은 스물여덟 자였다. 집현전 학자들이 해례본을 펴냈다. 오늘날 한글로 이어진다. 많은 사람들이 쉽게 익혀 쓰고 있다.' });
  assert.equal(r.status, 201, r.text);
  const pid = r.json.project.id;
  r = await c.call('POST', `/api/projects/${pid}/plan`, {});
  assert.equal(r.status, 200, r.text);
  let v: any;
  for (let i = 0; i < 100; i++) { v = (await c.call('GET', `/api/projects/${pid}`)).json; if (v.project.status !== 'running') break; await new Promise(x => setTimeout(x, 100)); }
  assert.equal(v.project.status, 'plan_ready', JSON.stringify(v.project.error));
  assert.ok(v.scenes.length > 0 && v.clips.length > 0);
  assert.equal(v.clips.every((x: any) => x.tts_status === 'pending'), true, '기획 단계에서는 음성·영상을 만들지 않는다');
  // 씬 수정 — 방식·대본
  const sid = v.scenes[0].id;
  r = await c.call('PUT', `/api/scenes/${sid}`, { render: 'video', title: '손본 제목' });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.scenes[0].title, '손본 제목');
  // 요청 칸에 이미지를 올리고 이어서 생성
  const { update } = await import('../db.ts');
  update('scenes', sid, { needs_json: JSON.stringify([{ id: 'n1', role: 'person', label: '세종 어진', why: '얼굴 고정', required: true, asset_id: null, skipped: false }]) });
  const fd = new FormData(); fd.append('files', new Blob([new Uint8Array(PNG)], { type: 'image/png' }), 'sejong.png');
  r = await c.call('POST', `/api/scenes/${sid}/needs/n1/upload`, undefined, { form: fd });
  assert.equal(r.status, 200, r.text);
  const sc = r.json.scenes[0];
  assert.equal(sc.needs[0].asset_id != null, true); assert.ok(sc.asset_ids.includes(sc.needs[0].asset_id));
  assert.equal(r.json.assets.find((a: any) => a.id === sc.needs[0].asset_id).role, 'person');
  r = await c.call('POST', `/api/projects/${pid}/assets/confirm`, {});
  assert.equal(r.status, 200, r.text); assert.equal(r.json.project.assets_confirmed, 1);
  await c.call('POST', `/api/projects/${pid}/stop`, {});
  for (let i = 0; i < 100 && (await c.call('GET', `/api/projects/${pid}`)).json.project.running; i++) await new Promise(x => setTimeout(x, 100));
});
