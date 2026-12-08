// 백엔드 기반 계층 단위 테스트 — 마이그레이션 · 설정 검증 · 스키마 검증 · 라우터 · 속도 제한 · 비밀번호
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { migrate, migrationStatus } from '../db/migrate.ts';
import { MIGRATIONS } from '../db/migrations.ts';
import { loadSettings } from '../settings.ts';
import { S, validate } from '../core/validate.ts';
import { Router } from '../core/router.ts';
import { createRateLimiter } from '../core/rateLimit.ts';
import { hashPassword, verifyPassword, passwordProblem } from '../modules/auth/password.ts';
import { buildOpenApi } from '../core/openapi.ts';
import { renderMetrics, inc, observe, resetMetrics } from '../core/metrics.ts';
import type { Route } from '../core/http.ts';

test('마이그레이션: 빈 DB에 전부 적용되고, 다시 돌려도 아무 일도 없다', () => {
  const db = new DatabaseSync(':memory:');
  const applied = migrate(db);
  assert.deepEqual(applied, MIGRATIONS.map(m => m.id));
  assert.deepEqual(migrate(db), []);
  const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]).map(t => t.name);
  for (const t of ['projects', 'clips', 'users', 'sessions', 'audit_log', 'render_jobs', 'schema_migrations']) assert.ok(tables.includes(t), `${t} 테이블`);
  const cols = (db.prepare('PRAGMA table_info(projects)').all() as { name: string }[]).map(c => c.name);
  assert.ok(cols.includes('user_id'));
  assert.ok(migrationStatus(db).every(m => m.applied && !m.drift));
});

test('마이그레이션: 이미 테이블이 있는 기존 DB에도 이어서 적용된다', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(MIGRATIONS[0].sql);                                  // 로그인 도입 전의 DB를 흉내
  db.prepare("INSERT INTO projects (title) VALUES ('옛 프로젝트')").run();
  migrate(db);
  const row = db.prepare('SELECT title, user_id FROM projects').get() as { title: string; user_id: number | null };
  assert.equal(row.title, '옛 프로젝트'); assert.equal(row.user_id, null);
});

test('마이그레이션: 실패하면 그 마이그레이션만 롤백되고 오류에 번호가 담긴다', () => {
  const db = new DatabaseSync(':memory:');
  const bad = [{ id: 1, name: 'ok', sql: 'CREATE TABLE a (x INTEGER);' }, { id: 2, name: 'broken', sql: 'CREATE TABLE b (x INTEGER); CREATE TABLE a (x INTEGER);' }];
  assert.throws(() => migrate(db, bad), /마이그레이션 2\(broken\) 실패/);
  const names = (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]).map(t => t.name);
  assert.ok(names.includes('a') && !names.includes('b'));
  assert.deepEqual(migrationStatus(db, bad).map(m => m.applied), [true, false]);
});

test('마이그레이션: 적용 후 SQL이 바뀌면 drift로 표시한다', () => {
  const db = new DatabaseSync(':memory:');
  migrate(db, [{ id: 1, name: 'a', sql: 'CREATE TABLE a (x INTEGER);' }]);
  assert.equal(migrationStatus(db, [{ id: 1, name: 'a', sql: 'CREATE TABLE a (y INTEGER);' }])[0].drift, true);
  assert.throws(() => migrate(db, [{ id: 2, name: 'x', sql: '' }, { id: 1, name: 'y', sql: '' }]), /오름차순/);
});

test('설정: 기본값과 잘못된 값 검증', () => {
  const d = loadSettings({});
  assert.equal(d.port, 4300); assert.equal(d.authRequired, true); assert.equal(d.sessionTtlDays, 7); assert.deepEqual(d.corsOrigins, []);
  const s = loadSettings({ PORT: '8080', AUTH_REQUIRED: 'off', CORS_ORIGINS: 'http://a.com, http://b.com', MAX_UPLOAD_MB: '50' });
  assert.equal(s.port, 8080); assert.equal(s.authRequired, false); assert.deepEqual(s.corsOrigins, ['http://a.com', 'http://b.com']); assert.equal(s.maxUploadMb, 50);
  assert.throws(() => loadSettings({ PORT: 'abc', AUTH_REQUIRED: 'maybe', LOG_LEVEL: 'loud' }), (e: Error) => /PORT/.test(e.message) && /AUTH_REQUIRED/.test(e.message) && /LOG_LEVEL/.test(e.message));
});

test('검증: 필수·형식·범위·열거형·중첩·알 수 없는 필드 제거', () => {
  const schema = S.obj({ email: S.str({ format: 'email' }), age: S.int({ min: 1, max: 120 }), style: S.str({ enum: ['a', 'b'], optional: true }), tags: S.arr(S.str({ max: 3 }), { max: 2, optional: true }) });
  const ok = validate(schema, { email: ' a@b.co ', age: '30', extra: 1 });
  assert.ok(ok.ok); assert.deepEqual((ok as any).value, { email: 'a@b.co', age: 30 });
  const bad = validate(schema, { email: 'x', age: 0.5, style: 'z', tags: ['abcd', 'a', 'b'] });
  assert.ok(!bad.ok);
  const msg = (bad as any).errors.join('\n');
  for (const k of ['email', 'age', 'style', 'tags']) assert.match(msg, new RegExp(k));
  assert.ok(!validate(schema, {}).ok);
  assert.ok(validate(S.obj({ n: S.str({ optional: true, nullable: true }) }), { n: null }).ok);
});

test('라우터: 경로 파라미터·메서드 불일치(405)·중복 등록 거부', () => {
  const h = () => ({});
  const mk = (method: Route['method'], path: string): Route => ({ method, path, summary: 's', tag: 't', auth: 'public', handler: h });
  const r = new Router().add(mk('GET', '/api/projects/:id'), mk('DELETE', '/api/projects/:id'), mk('GET', '/api/projects'));
  const hit = r.match('GET', '/api/projects/12') as any;
  assert.equal(hit.route.path, '/api/projects/:id'); assert.deepEqual(hit.params, { id: '12' });
  assert.deepEqual(((r.match('POST', '/api/projects/12') as any).allow as string[]).sort(), ['DELETE', 'GET']);
  assert.equal(r.match('GET', '/api/nope'), null);
  assert.throws(() => r.add(mk('GET', '/api/projects')), /라우트 중복/);
});

test('속도 제한: 한도를 넘으면 거절하고 retryAfter를 알려 준다 (키별로 따로 센다)', () => {
  const rl = createRateLimiter(3, 60_000);
  assert.ok([1, 2, 3].every(() => rl.hit('ip-a').ok));
  const blocked = rl.hit('ip-a');
  assert.ok(!blocked.ok && blocked.retryAfterSec >= 1 && blocked.remaining === 0);
  assert.ok(rl.hit('ip-b').ok);
});

test('비밀번호: 해시는 매번 달라도 검증되고, 틀린 값·변조·약한 비밀번호는 거절한다', async () => {
  const [h1, h2] = await Promise.all([hashPassword('pass1234'), hashPassword('pass1234')]);
  assert.notEqual(h1, h2); assert.match(h1, /^scrypt\$16384\$8\$1\$/);
  assert.ok(await verifyPassword('pass1234', h1));
  assert.ok(!(await verifyPassword('pass12345', h1)));
  const tampered = h1.slice(0, -10) + (h1.at(-10) === 'A' ? 'B' : 'A') + h1.slice(-9);
  assert.ok(!(await verifyPassword('pass1234', tampered)));
  assert.ok(!(await verifyPassword('x', 'plaintext')));
  assert.ok(passwordProblem('short1') && passwordProblem('onlyletters') && passwordProblem('12345678'));
  assert.equal(passwordProblem('good-pass-1'), null);
});

test('OpenAPI·메트릭: 라우트 선언에서 명세가 만들어지고 Prometheus 형식으로 지표를 낸다', () => {
  const routes: Route[] = [{ method: 'POST', path: '/api/x/:id', summary: '테스트', tag: 't', auth: 'user', resource: 'project', body: S.obj({ a: S.int({ min: 1 }), b: S.str({ optional: true }) }), handler: () => ({}) }];
  const spec: any = buildOpenApi(routes, '9.9.9');
  const op = spec.paths['/api/x/{id}'].post;
  assert.equal(spec.info.version, '9.9.9'); assert.deepEqual(op.requestBody.content['application/json'].schema.required, ['a']); assert.ok(op.responses['401'] && op.responses['404']);
  resetMetrics(); inc('http_requests_total', { method: 'GET', route: '/x', status: '200' }); observe('http_request_duration_seconds', { route: '/x' }, 0.03);
  const text = renderMetrics();
  assert.match(text, /http_requests_total\{method="GET",route="\/x",status="200"\} 1/);
  assert.match(text, /http_request_duration_seconds_bucket\{route="\/x",le="0.05"\} 1/);
  assert.match(text, /http_request_duration_seconds_count\{route="\/x"\} 1/);
});
