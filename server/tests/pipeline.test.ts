// 통합 파이프라인 검증 + 안정성 테스트 (외부 API 없이 — 오프라인 모드와 가짜 Runway 서버)
//  1) 소스 텍스트·레퍼런스 사진 → 기획 → 분할 → TTS → 프롬프트 → 영상 → 타임라인 → 최종 mp4
//  2) 특정 단계 실패 시 그 단계만 재생성되고 앞 단계 결과물(TTS)은 유지
//  3) Runway 모더레이션 실패 → 인물 사진 제외 단계로 우회해 성공
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

process.env.RUNWAY_POLL_MS = '20';
const { DATA } = await import('../config.ts');
const { q, insert, setClip } = await import('../db.ts');
const { startRun, isRunning } = await import('../pipeline/orchestrator.ts');
const { ffmpeg, probeDurationMs } = await import('../media.ts');
const { generateVideo } = await import('../pipeline/video.ts');
const { renderTimeline } = await import('../pipeline/render.ts');
const { syncTimeline } = await import('../pipeline/orchestrator.ts');
const { splitItem, duplicateItem, totalDur, cuesFor, itemDur } = await import('../../shared/timeline.ts');

const SOURCE = `1443년 세종은 백성을 위해 훈민정음 스물여덟 자를 창제하였다. 당시 백성들은 한자를 배우기 어려워 억울한 일이 있어도 글로 호소하기 힘들었다.
세종은 집현전 학자들과 함께 글자의 원리를 연구하였다. 자음은 발음 기관의 모양을, 모음은 하늘과 땅과 사람을 본떠 만들었다.
1446년 훈민정음은 반포되었고, 해례본에는 글자를 만든 원리와 쓰임이 자세히 기록되었다. 최만리 등 일부 신하는 새 문자에 반대하는 상소를 올렸다.`;

const waitDone = async (pid: number, ms = 180_000) => {
  const t0 = Date.now();
  while (isRunning(pid)) { if (Date.now() - t0 > ms) throw new Error('timeout'); await new Promise(r => setTimeout(r, 200)); }
  return q.project(pid)!;
};

let img = '';
before(async () => {
  img = path.join(DATA, 'test_palace.png');
  if (!fs.existsSync(img)) await ffmpeg(['-f', 'lavfi', '-i', 'testsrc2=s=800x600', '-frames:v', '1', img]);
});

test('통합: 입력부터 최종 렌더링 파일까지', { timeout: 240_000 }, async () => {
  const pid = insert('projects', { topic: '훈민정음 창제', source_text: SOURCE, style: 'real', target_sec: 30, gen_mode: 'offline', aspect: '16:9' });
  insert('assets', { project_id: pid, role: 'background', path: img, filename: 'palace.png', mime: 'image/png', note: '궁궐' });
  startRun(pid);
  const p = await waitDone(pid);
  assert.equal(p.status, 'done', p.error || '');
  const clips = q.clips(pid);
  assert.ok(q.scenes(pid).length >= 1 && clips.length >= 2);
  for (const c of clips) {
    assert.equal(c.tts_status, 'done'); assert.equal(c.prompt_status, 'done'); assert.equal(c.video_status, 'done');
    assert.ok(fs.existsSync(c.video_path!) && fs.existsSync(c.tts_path!));
  }
  assert.ok(p.export_path && fs.existsSync(p.export_path), 'final mp4');
  const total = clips.reduce((a, c) => a + (c.duration_ms || 0), 0);
  const dur = await probeDurationMs(p.export_path!);
  assert.ok(dur >= total - 500, `export ${dur}ms < 내레이션 합 ${total}ms`);
  assert.ok(fs.existsSync(p.export_path!.replace(/\.mp4$/, '.srt')));
  assert.ok(p.ready_ms! > 0);
});

test('편집: 클립을 재생 위치에서 나누고 복제해 내보내면 길이·자막·내레이션이 이어진다', { timeout: 240_000 }, async () => {
  const pid = insert('projects', { topic: '분할 테스트', source_text: SOURCE, target_sec: 20, gen_mode: 'offline' });
  startRun(pid); await waitDone(pid);
  let tl = await syncTimeline(pid);
  const first = tl.items[0], clip = q.clip(first.clipId)!;
  const before = totalDur(tl);
  const cut = splitItem(tl, first.id, 1.2)!; tl = cut.tl;
  assert.equal(tl.items.length, 2 + (q.clips(pid).length - 1), '아이템이 하나 늘어남');
  const [a, b] = [tl.items[0], tl.items[1]];
  assert.ok(Math.abs(totalDur(tl) - before) < 0.01, '나눠도 전체 길이는 그대로');
  assert.equal(b.audioOffset, 1.2); assert.equal(a.audioOffset, undefined); assert.equal(b.transition, 'cut');
  assert.equal(splitItem(tl, a.id, 0.1), null, '너무 짧은 조각은 만들지 않는다');
  // 뒤쪽 조각의 자막은 이미 지나간 내레이션 부분을 빼고 시작한다
  const cuesA = cuesFor(clip, a, 22), cuesB = cuesFor(clip, b, 22);
  assert.ok(cuesA.length && cuesB.length && cuesB[0].start >= 0 && cuesB.every(c => c.end <= itemDur(b) + 0.01));
  assert.ok(cuesA.every(c => c.end <= itemDur(a) + 0.01));
  tl = duplicateItem(tl, a.id)!.tl;
  assert.equal(tl.items.length, 3 + (q.clips(pid).length - 1));
  const out = await renderTimeline(pid, tl);
  const dur = await probeDurationMs(out);
  assert.ok(Math.abs(dur / 1000 - totalDur(tl)) < 0.6, `내보낸 길이 ${dur}ms ≈ 타임라인 ${totalDur(tl)}s`);
  assert.ok(fs.readFileSync(out.replace(/\.mp4$/, '.srt'), 'utf8').trim().length > 0);
});

test('안정성: 실패한 단계만 재생성되고 앞 단계 결과물은 유지', { timeout: 240_000 }, async () => {
  const pid = insert('projects', { topic: '훈민정음', source_text: SOURCE, target_sec: 20, gen_mode: 'offline' });
  startRun(pid); await waitDone(pid);
  const [c1, c2] = q.clips(pid);
  const keepTts = c1.tts_path, keepPrompt = c1.prompt_text, keepVideo2 = c2.video_path;
  setClip(c1.id, { video_status: 'failed', video_path: null, video_error: 'Runway 500' });
  startRun(pid);
  const p = await waitDone(pid);
  assert.equal(p.status, 'done');
  const after1 = q.clip(c1.id)!, after2 = q.clip(c2.id)!;
  assert.equal(after1.tts_path, keepTts, 'TTS 보존');
  assert.equal(after1.prompt_text, keepPrompt, '프롬프트 보존');
  assert.ok(after1.video_path && fs.existsSync(after1.video_path), '영상만 재생성');
  assert.equal(after2.video_path, keepVideo2, '다른 클립은 그대로');
  assert.equal(q.takes(c1.id).length, 2);
});

test('안정성: Runway 모더레이션 실패 → 인물 사진 제외 단계로 우회', { timeout: 60_000 }, async () => {
  process.env.RUNWAY_API_KEY = 'test-key';
  const pid = insert('projects', { topic: 't', source_text: SOURCE, gen_mode: 'full', aspect: '16:9' });
  const person = insert('assets', { project_id: pid, role: 'person', path: img, filename: 'p.png', mime: 'image/png', note: '' });
  const bg = insert('assets', { project_id: pid, role: 'background', path: img, filename: 'b.png', mime: 'image/png', note: '' });
  const sid = insert('scenes', { project_id: pid, ord: 1, title: 's', text: 'x', asset_ids: JSON.stringify([person, bg]) });
  const cid = insert('clips', { project_id: pid, scene_id: sid, seq: 1, text: '세종은 훈민정음을 만들었다.', duration_ms: 4000, prompt_text: 'Total: 5s', tts_status: 'done', prompt_status: 'done' });
  const mp4 = path.join(DATA, 'test_out.mp4');
  if (!fs.existsSync(mp4)) await ffmpeg(['-f', 'lavfi', '-i', 'testsrc2=s=320x180:d=1', '-pix_fmt', 'yuv420p', mp4]);
  const submitted: any[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: any, init: any) => {
    const u = String(url);
    const ok = (body: any, status = 200) => new Response(typeof body === 'string' || body instanceof Uint8Array ? body as any : JSON.stringify(body), { status });
    if (u.endsWith('/uploads')) return ok({ uploadUrl: 'https://s3.test/up', fields: { k: 'v' }, runwayUri: `runway://${submitted.length}` });
    if (u === 'https://s3.test/up') return new Response(null, { status: 204 });
    if (u.endsWith('/text_to_video')) { submitted.push(JSON.parse(init.body)); return ok({ id: `task${submitted.length}` }); }
    if (u.includes('/tasks/task1')) return ok({ status: 'FAILED', failureCode: 'INPUT_PREPROCESSING.SAFETY.THIRD_PARTY', failure: 'face' });
    if (u.includes('/tasks/task2')) return ok({ status: 'SUCCEEDED', output: ['https://cdn.test/out.mp4'] });
    if (u === 'https://cdn.test/out.mp4') return ok(new Uint8Array(fs.readFileSync(mp4)));
    return realFetch(url, init);
  }) as typeof fetch;
  try {
    await generateVideo(q.project(pid)!, q.scene(sid), q.clip(cid)!, q.assets(pid), { stopped: false });
  } finally { globalThis.fetch = realFetch; delete process.env.RUNWAY_API_KEY; }
  const c = q.clip(cid)!;
  assert.equal(submitted.length, 2);
  assert.equal(submitted[0].references.length, 2, '0단계: 인물+배경');
  assert.equal(submitted[1].references.length, 1, '1단계: 인물 제외');
  assert.doesNotMatch(submitted[1].promptText, /@Image 2/);
  assert.equal(c.video_status, 'done'); assert.equal(c.fallback_level, 1);
  assert.equal(q.takes(cid)[0].source, 'runway');
});

test('안정성: 이미 요청한 Runway 작업은 다시 요청하지 않고 결과만 받아온다 (조회 일시 오류도 재요청 없음)', { timeout: 60_000 }, async () => {
  process.env.RUNWAY_API_KEY = 'test-key';
  const pid = insert('projects', { topic: 't', source_text: SOURCE, gen_mode: 'full', aspect: '16:9' });
  const sid = insert('scenes', { project_id: pid, ord: 1, title: 's', text: 'x', asset_ids: '[]' });
  const cid = insert('clips', { project_id: pid, scene_id: sid, seq: 1, text: '위화도에서 회군했다.', duration_ms: 3000, prompt_text: 'x', tts_status: 'done', prompt_status: 'done', runway_task_id: 'old', fallback_level: 2 });
  const mp4 = path.join(DATA, 'test_out.mp4');
  const realFetch = globalThis.fetch;
  let polls = 0, submits = 0;
  globalThis.fetch = (async (url: any, init: any) => {
    const u = String(url);
    if (u.endsWith('/text_to_video')) submits++;
    if (u.includes('/tasks/old')) return ++polls === 1 ? new Response('busy', { status: 503 }) : new Response(JSON.stringify({ status: 'SUCCEEDED', output: ['https://cdn.test/old.mp4'] }));
    if (u === 'https://cdn.test/old.mp4') return new Response(new Uint8Array(fs.readFileSync(mp4)));
    return realFetch(url, init);
  }) as typeof fetch;
  try { await generateVideo(q.project(pid)!, q.scene(sid), q.clip(cid)!, [], { stopped: false }); }
  finally { globalThis.fetch = realFetch; delete process.env.RUNWAY_API_KEY; }
  assert.equal(submits, 0);
  assert.equal(q.clip(cid)!.video_status, 'done');
  assert.equal(q.clip(cid)!.fallback_level, 2);
});

test('안정성: 서버 재시작 — 생성 중 끊긴 프로젝트만 자동 재개 대상, 사용자가 중지한 것은 제외', async () => {
  const { recoverInterrupted } = await import('../pipeline/orchestrator.ts');
  const mk = (stage: string, error: string | null) => insert('projects', { topic: 't', source_text: 'x', status: 'running', stage, error });
  const cut = mk('generate', null), stopped = mk('generate', '중지 요청'), planning = mk('plan', null);
  const ids = recoverInterrupted();
  assert.ok(ids.includes(cut) && !ids.includes(stopped) && !ids.includes(planning));
  assert.equal(q.project(cut)!.status, 'stopped');
});

test('모션그래픽 코드 수정: 새 테이크로 반영되고, 검사에 실패하면 기존 영상을 유지', { timeout: 300_000 }, async () => {
  const { editMotionClip } = await import('../pipeline/orchestrator.ts');
  const { MotionCodeError, userCodeIssues } = await import('../pipeline/motion.ts');
  const pid = insert('projects', { topic: '코드 수정', source_text: SOURCE, target_sec: 15, gen_mode: 'offline', mg_style: 'ink-wash' });
  startRun(pid); await waitDone(pid);
  const clip = q.clips(pid).find(c => /data-composition-id/.test(c.prompt_text || '') && c.video_status === 'done')!;
  assert.ok(clip, '모션그래픽 클립');
  const takes = () => q.takesOfProject(pid).filter(t => t.clip_id === clip.id).length;
  const n = takes();

  await editMotionClip(clip.id, clip.prompt_text!.replace('#d9b36c}', '#ff5533}'));
  const edited = q.clip(clip.id)!;
  assert.notEqual(edited.video_path, clip.video_path);
  assert.ok(fs.existsSync(edited.video_path!) && edited.prompt_text!.includes('#ff5533'));
  assert.equal(takes(), n + 1);
  assert.ok(fs.readdirSync(path.join(DATA, 'mg', String(pid), 'history')).length === 1, '이전 코드 보관');

  for (const bad of [edited.prompt_text!.replace(/__timelines/g, '__none'), edited.prompt_text!.replace('</body>', '<iframe src="/etc/hosts"></iframe></body>')]) {
    assert.ok(userCodeIssues(bad).length);
    await assert.rejects(editMotionClip(clip.id, bad), MotionCodeError);
  }
  assert.equal(q.clip(clip.id)!.video_path, edited.video_path);
  assert.equal(takes(), n + 1);
});

test('시댄스 재생성: 성공하면 새 테이크, 전부 실패하면 기존 영상을 유지', { timeout: 120_000 }, async () => {
  const { regenerateClip, clipBusy } = await import('../pipeline/orchestrator.ts');
  process.env.RUNWAY_API_KEY = 'test-key';
  const pid = insert('projects', { topic: 't', source_text: SOURCE, gen_mode: 'full', aspect: '16:9' });
  const sid = insert('scenes', { project_id: pid, ord: 1, title: 's', text: 'x', asset_ids: '[]' });
  const mp4 = path.join(DATA, 'test_out.mp4');
  if (!fs.existsSync(mp4)) await ffmpeg(['-f', 'lavfi', '-i', 'testsrc2=s=320x180:d=1', '-pix_fmt', 'yuv420p', mp4]);
  const cid = insert('clips', { project_id: pid, scene_id: sid, seq: 1, text: '위화도에서 회군했다.', duration_ms: 3000, prompt_text: 'x', kind: 'video', tts_status: 'done', prompt_status: 'done', video_status: 'done', video_path: mp4, fallback_level: 0 });
  insert('takes', { clip_id: cid, path: mp4, source: 'runway', fallback_level: 0 });
  let status = 'SUCCEEDED';
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: any, init: any) => {
    const u = String(url);
    if (u.endsWith('/text_to_video')) return new Response(JSON.stringify({ id: 'regen' }));
    if (u.includes('/tasks/regen')) return new Response(JSON.stringify(status === 'SUCCEEDED' ? { status, output: ['https://cdn.test/new.mp4'] } : { status, failure: 'bad input' }));
    if (u === 'https://cdn.test/new.mp4') return new Response(new Uint8Array(fs.readFileSync(mp4)));
    return realFetch(url, init);
  }) as typeof fetch;
  const wait = async () => { while (clipBusy(cid)) await new Promise(r => setTimeout(r, 100)); return q.clip(cid)!; };
  try {
    regenerateClip(cid, 'video');
    const ok = await wait();
    assert.notEqual(ok.video_path, mp4); assert.equal(ok.video_status, 'done');
    status = 'FAILED';
    regenerateClip(cid, 'video');
    const kept = await wait();
    assert.equal(kept.video_path, ok.video_path); assert.equal(kept.fallback_level, 0);
    assert.match(kept.video_error!, /기존 영상을 유지/);
  } finally { globalThis.fetch = realFetch; delete process.env.RUNWAY_API_KEY; }
});
