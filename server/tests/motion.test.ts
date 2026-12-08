// 모션그래픽 스타일 카탈로그(Lemo-Opuscar 66종) · 모션그래픽 판정 규칙
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { listMgStyles, mgSlugs, mgStyle, readDirectorMd, readStyleMd } from '../pipeline/lemo/catalog.ts';
import { isMotion, motionSeconds } from '../pipeline/motion.ts';
import type { Project, Scene } from '../db.ts';

test('스타일 카탈로그: 66종, 모두 STYLE.md · 한국어 이름 · 썸네일을 가진다', () => {
  const list = listMgStyles();
  assert.equal(list.length, 66);
  assert.equal(new Set(mgSlugs()).size, 66);
  for (const s of list) {
    assert.ok(readStyleMd(s.slug).length > 500, `${s.slug} STYLE.md`);
    assert.ok(/[가-힣]/.test(s.name), `${s.slug} 한국어 이름`);
    assert.ok(fs.existsSync(path.join(import.meta.dirname, '..', '..', 'web', 'public', s.thumb)), `${s.slug} 썸네일`);
  }
  assert.ok(list.some(s => s.recommended));
  assert.ok(readDirectorMd().length > 5000);
});

test('isMotion: 스타일을 고르고 인물 대사(립싱크) 장면이 아닐 때만 모션그래픽', () => {
  const p = (mg: string | null) => ({ mg_style: mg } as Project);
  const sc = (mode: string) => ({ mode } as Scene);
  assert.equal(isMotion(p('newsreel'), sc('narration')), true);
  assert.equal(isMotion(p('newsreel'), sc('character')), false);
  assert.equal(isMotion(p(null), sc('narration')), false);
  assert.equal(isMotion(p(''), sc('narration')), false);
  assert.equal(isMotion(p('없는스타일'), sc('narration')), false);
  assert.equal(isMotion(p('newsreel'), sc('narration'), { kind: 'video' }), false);
  assert.equal(isMotion(p('newsreel'), sc('character'), { kind: 'motion' }), true);   // 시댄스 상한에 밀린 인물 대사
  assert.equal(mgStyle('chalkboard')?.slug, 'chalkboard');
});

test('motionSeconds: 내레이션 길이 + 0.6초, 최소 3초', () => {
  assert.equal(motionSeconds({ duration_ms: 7040 }), 7.6);
  assert.equal(motionSeconds({ duration_ms: 500 }), 3);
});

import { pickVideoClips, MIX, splitHead, splitForSeedance, assignKinds } from '../pipeline/mix.ts';
import { ASPECTS } from '../config.ts';
import { insert, q, run } from '../db.ts';

// ranks: 2=립싱크, 1=기획서 video
const mk = (durs: number[], ranks: Record<number, 1 | 2> = {}) => durs.map((dur, i) => ({ id: i + 1, dur, bill: Math.max(4, Math.ceil(dur + 0.3)), rank: (ranks[i] ?? 0) as 0 | 1 | 2 }));
const share = (clips: ReturnType<typeof mk>, picked: Set<number>) => clips.filter(c => picked.has(c.id)).reduce((a, c) => a + c.bill, 0) / clips.reduce((a, c) => a + c.dur, 0);

test('시댄스 구성비: 100초에서 청구 길이 15~20초, 기획서 힌트 우선', () => {
  const clips = mk([12, 12, 12, 8, 8, 12, 12, 12, 12], { 3: 1, 4: 1 });
  const picked = pickVideoClips(clips);
  assert.deepEqual([...picked].sort(), [4, 5]);
  const r = share(clips, picked);
  assert.ok(r >= MIX.min && r <= MIX.max, `비율 ${r}`);
});

test('시댄스 구성비: 힌트·립싱크가 아무리 많아도 20%를 넘지 않는다', () => {
  const ranks: Record<number, 1 | 2> = {};
  for (let i = 0; i < 10; i++) ranks[i] = i % 2 ? 1 : 2;
  const many = mk(Array(10).fill(7), ranks);
  const picked = pickVideoClips(many);
  assert.ok(share(many, picked) <= MIX.max);
  assert.ok(picked.has(1));   // 립싱크가 먼저
});

test('시댄스 구성비: 상한에 들어가는 컷이 없으면 0 — 상한을 어기지 않는다', () => {
  assert.equal(pickVideoClips(mk([12, 12], { 0: 2 })).size, 0);
});

test('문장 경계로 앞부분 떼어내기', () => {
  assert.deepEqual(splitHead('첫 문장입니다. 둘째 문장입니다. 셋째 문장입니다.', 20), ['첫 문장입니다. 둘째 문장입니다.', '셋째 문장입니다.']);
  assert.equal(splitHead('문장이 하나뿐입니다.', 50), null);
});

test('DB: 긴 영상 장면을 잘라 100초당 20초 안에서 시댄스를 배정하고, 넘치는 인물 대사는 모션그래픽', () => {
  const style = mgSlugs()[0];
  const pid = insert('projects', { topic: '비율', source_text: 'x', mg_style: style, user_id: null });
  const sentence = '임금은 밤이 깊도록 책을 펼쳐 두고 글자를 살폈습니다.';
  const long = Array(3).fill(sentence).join(' ');
  const addScene = (ord: number, mode: string, render: string, text: string) => {
    const sid = insert('scenes', { project_id: pid, ord, title: `s${ord}`, speaker: '내레이터', mode, render, text, asset_ids: '[]', facts_json: '[]' });
    return insert('clips', { project_id: pid, scene_id: sid, seq: 1, text });
  };
  const speech = Array(6).fill(sentence).join(' ');
  addScene(1, 'character', 'video', speech);
  for (let i = 2; i <= 8; i++) addScene(i, 'narration', 'motion', long);
  const p = q.project(pid)!;
  splitForSeedance(p);
  const clips = q.clips(pid);
  assert.equal(clips.length, 9);                                   // 첫 씬만 둘로 나뉜다
  assert.equal(`${clips[0].text} ${clips[1].text}`, speech);
  for (const c of clips) run("UPDATE clips SET duration_ms=?, tts_status='done' WHERE id=?", Math.round(c.text.length / 7 * 1000), c.id);
  assignKinds(p);
  const after = q.clips(pid);
  const total = after.reduce((a, c) => a + c.duration_ms! / 1000, 0);
  const sec = after.filter(c => c.kind === 'video').reduce((a, c) => a + Math.max(4, Math.ceil(c.duration_ms! / 1000 + 0.3)), 0);
  assert.ok(sec > 0 && sec <= total * 0.2, `${sec}/${total}`);
  assert.equal(after[0].kind, 'video');
  assert.equal(after[1].kind, 'motion');                            // 같은 인물 대사 씬이라도 상한을 넘으면 모션그래픽
  assert.equal(isMotion(p, q.scene(after[1].scene_id), after[1]), true);

  const noStyle = insert('projects', { topic: '스타일 없음', source_text: 'x', mg_style: '', user_id: null });
  const sid = insert('scenes', { project_id: noStyle, ord: 1, title: 's', speaker: '내레이터', mode: 'narration', render: 'video', text: 'x', asset_ids: '[]', facts_json: '[]' });
  for (let i = 1; i <= 6; i++) insert('clips', { project_id: noStyle, scene_id: sid, seq: i, text: '가'.repeat(60), duration_ms: 8000 });
  assignKinds(q.project(noStyle)!);
  const kinds = q.clips(noStyle).map(c => c.kind);
  assert.equal(kinds.filter(k => k === 'video').length, 1);        // 48초의 20% = 9.6초 → 9초짜리 한 컷
  assert.equal(kinds.filter(k => k === 'still').length, 5);
});

test('시댄스는 480p로 요청하고, 최종 영상 크기는 720p', () => {
  for (const a of Object.values(ASPECTS)) {
    const [w, h] = a.ratio.split(':').map(Number);
    assert.equal(Math.min(w, h), 480);
    assert.equal(Math.max(w, h), 854);
    assert.equal(Math.min(a.w, a.h), 720);
  }
});
