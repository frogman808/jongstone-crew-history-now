// 단위 기능 검증 — 15초 분할, 씬 헤더 삽입, 프롬프트 검증 규칙, 자막 큐
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildScriptMarkdown, ensureHeaders, parseScript, splitIntoClips, MAX_CHARS } from '../pipeline/script.ts';
import { verifyFacts } from '../pipeline/planner.ts';
import { cuesFor, newItem } from '../../shared/timeline.ts';
import { linearAlignment } from '../pipeline/tts.ts';

const LONG = `세종은 1418년 조선의 제4대 왕으로 즉위하였다. 그는 집현전을 확대하여 젊은 학자들이 학문을 연구하게 하였다. 당시 백성들은 한자를 배우기 어려워 억울한 일을 당해도 글로 호소하기 힘들었다. 세종은 이를 안타깝게 여겨 백성이 쉽게 익혀 쓸 수 있는 문자를 만들고자 하였다. 1443년 세종은 훈민정음 스물여덟 자를 창제하였고 1446년 이를 반포하였다. 훈민정음 해례본에는 글자를 만든 원리와 쓰임이 자세히 설명되어 있다. 최만리 등 일부 신하들은 새 문자 창제에 반대하는 상소를 올리기도 하였다.`;

test('15초 분할: 모든 클립이 15초(MAX_CHARS) 이하이고 원문 손실이 없다', () => {
  const clips = splitIntoClips(LONG);
  assert.ok(clips.length >= 3, `클립 ${clips.length}개`);
  for (const c of clips) assert.ok(c.length <= MAX_CHARS, `${c.length}자 > ${MAX_CHARS}: ${c}`);
  assert.equal(clips.join(' ').replace(/\s/g, ''), LONG.replace(/\s/g, ''));
});

test('15초 분할: 문장부호 없는 긴 문장도 어절 경계에서 자른다', () => {
  const noPunct = '조선 시대의 과학 기술은 세종 대에 크게 발전하였는데 장영실은 자격루와 앙부일구 같은 기구를 만들어 백성들이 시간을 알 수 있게 하였고 측우기를 통해 강우량을 측정하여 농사에 도움을 주었으며 천문 관측 기구인 혼천의도 제작하였다';
  const clips = splitIntoClips(noPunct);
  assert.ok(clips.length >= 2);
  for (const c of clips) { assert.ok(c.length <= MAX_CHARS); assert.ok(!/^\S*\s?$/.test(c) || c.length > 3); }
  assert.equal(clips.join(' ').replace(/\s/g, ''), noPunct.replace(/\s/g, ''));
});

test('15초 분할: 인용문 뒤 "~라고 적혀 있다"가 따로 떨어지지 않는다', () => {
  const clips = splitIntoClips('서문에는 "내가 이를 불쌍히 여겨 새로 스물여덟 글자를 만든다."라고 적혀 있다. 세종은 뜻을 굽히지 않았다.');
  assert.ok(!clips.some(c => /^라고/.test(c)), clips.join(' | '));
  assert.equal(splitIntoClips('세종(1397~1450)은 조선의 제4대 왕이다.').length, 1);   // 연도 범위의 ~는 문장 끝이 아님
});

test('씬 헤더 삽입: 씬 목록 → 헤더 대본 → 다시 파싱하면 같은 씬', () => {
  const scenes = [
    { title: '세종의 고민', speaker: '내레이터', mode: 'narration', text: '백성들은 글을 몰랐다.' },
    { title: '1443년 훈민정음', speaker: '세종', mode: 'character', text: '내 이를 딱하게 여겨 새로 스물여덟 자를 만드노니.' },
  ];
  const md = buildScriptMarkdown(scenes);
  assert.match(md, /^# 씬 01\. 세종의 고민$/m);
  assert.match(md, /^# 씬 02\. 1443년 훈민정음$/m);
  const parsed = parseScript(md);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[1].title, '1443년 훈민정음');   // 연도로 시작하는 제목이 번호로 먹히지 않음
  assert.equal(parsed[1].speaker, '세종');
  assert.equal(parsed[1].mode, 'character');
  assert.equal(parsed[0].text, '백성들은 글을 몰랐다.');
});

test('헤더 자동 삽입: 헤더 없는 대본에 씬 헤더를 넣는다', () => {
  const raw = LONG.split('. ').reduce((acc, s, i) => acc + s + (i % 2 ? '.\n\n' : '. '), '');
  const md = ensureHeaders(raw, 20);
  const heads = md.split('\n').filter(l => /^# 씬 \d+\./.test(l));
  assert.ok(heads.length >= 2, md);
  assert.equal(parseScript(md).length, heads.length);
  assert.equal(ensureHeaders('# 이미 헤더\n본문'), '# 이미 헤더\n본문\n');   // 헤더가 있으면 그대로
});

test('사료 대조: 원문 인용은 verified, 지어낸 문장은 아님', () => {
  const r = verifyFacts(LONG, ['1443년 세종은 훈민정음 스물여덟 자를 창제하였고', '세종은 1450년에 한글을 반포했다']);
  assert.equal(r[0].verified, true);
  assert.equal(r[1].verified, false);
});

test('자막 큐: 타임스탬프 기준으로 0~길이 안에 순서대로 배치', () => {
  const text = '1443년 세종은 훈민정음 스물여덟 자를 창제하였고 1446년 이를 반포하였다.';
  const clip = { id: 1, text, duration_ms: 6000, alignment_json: JSON.stringify(linearAlignment(text, 6)) };
  const item = newItem(clip);
  const cues = cuesFor(clip, item, 14);
  assert.ok(cues.length >= 2);
  for (let i = 0; i < cues.length; i++) {
    assert.ok(cues[i].start >= 0 && cues[i].end <= item.out - item.in + 1e-6);
    if (i) assert.ok(cues[i].start >= cues[i - 1].start);
    assert.ok(cues[i].text.length <= 14 || !cues[i].text.includes(' '));
  }
  assert.equal(cues.map(c => c.text).join(' '), text);
  const edited = cuesFor(clip, { ...item, subtitle: '수정한 자막' }, 14);
  assert.deepEqual(edited.map(c => c.text), ['수정한 자막']);
});

// ── 줌 전환 ──
import { defaultTimeline, zoomScale, ZOOM_MAX, ZOOM_SEC, nextTransition } from '../../shared/timeline.ts';
import { zoomFilter } from '../pipeline/render.ts';

test('기본 타임라인: 모션그래픽 ↔ 영상 경계는 줌, 같은 종류의 씬 경계는 페이드', () => {
  const clips = [1, 2, 3, 4].map(id => ({ id, text: '', duration_ms: 4000, alignment_json: null }));
  const scene = (c: { id: number }) => (c.id <= 2 ? 1 : c.id === 3 ? 2 : 3);
  const kind = (c: { id: number }) => (c.id === 3 ? 'video' : 'motion');
  const tl = defaultTimeline(clips, () => undefined, scene, kind);
  assert.deepEqual(tl.items.map(i => i.transition), ['cut', 'cut', 'zoom', 'zoom']);
  assert.deepEqual(defaultTimeline(clips, () => undefined, scene).items.map(i => i.transition), ['cut', 'cut', 'fade', 'fade']);
});

test('줌 배율: 들어올 때 확대 → 1, 나갈 때 1 → 확대', () => {
  assert.equal(zoomScale(true, false, 0, 5), ZOOM_MAX);
  assert.equal(zoomScale(true, false, ZOOM_SEC, 5), 1);
  assert.equal(zoomScale(false, true, 1, 5), 1);
  assert.ok(Math.abs(zoomScale(false, true, 5, 5) - ZOOM_MAX) < 1e-9);
  assert.equal(zoomScale(false, false, 2, 5), 1);
  assert.deepEqual(['cut', 'fade', 'zoom'].map(t => nextTransition(t as any)), ['fade', 'zoom', 'cut']);
});

test('줌 필터 문자열: 확대 후 원래 크기로 잘라낸다', () => {
  const f = zoomFilter(true, true, 8, 1080, 1920);
  assert.match(f, /^scale=w='trunc\(iw\*\(1\+/); assert.match(f, /eval=frame,crop=1080:1920$/); assert.match(f, /clip\(\(t-7\.500\)/);
  assert.ok(!zoomFilter(false, true, 8, 1280, 720).includes('min(t/'));
});

// ── 장면 블록: 사용자가 정한 방식·이미지 배정이 AI 판단보다 우선 ──
import { applyBlocks } from '../pipeline/planner.ts';
test('블록 지정: 방식과 이미지가 해당 씬에만 붙는다', () => {
  const sc = (block: number, ids: number[], render: 'video' | 'motion') => ({ title: 't', summary: '', speaker: '내레이터', mode: 'narration' as const, visual: '', narration: 'x', asset_ids: ids, facts_used: [], render, block });
  const plan = { title: 't', synopsis: '', scenes: [sc(1, [1, 2], 'video'), sc(2, [2], 'motion'), sc(2, [], 'motion'), sc(0, [3], 'motion')] };
  const notes = '[장면 1] 방식: 모션그래픽 | 이미지: a | 내용: x\n[장면 2] 방식: 시댄스 영상 | 이미지: b | 내용: y\n[장면 3] 방식: AI가 정함 | 내용: z';
  const out = applyBlocks(plan, { notes }, [{ id: 1, note: '[장면 1] 서예' }, { id: 2, note: '[장면 2] 세종' }, { id: 3, note: '' }]);
  assert.deepEqual(out.scenes.map(s => s.render), ['motion', 'video', 'video', 'motion']);
  assert.deepEqual(out.scenes.map(s => s.asset_ids), [[1], [2], [2], [3]]);
  assert.equal(applyBlocks(plan, { notes: '' }, []), plan);
});

test('여러 모션그래픽 스타일: 후보 안에서만, 연속 중복 없이 배정', async () => {
  const { assignStyles } = await import('../pipeline/planner.ts');
  const { projectMgSlugs, mgSlugs } = await import('../pipeline/lemo/catalog.ts');
  const [a, b, c] = mgSlugs();
  const mk = (mg_style: string, render: 'video' | 'motion' = 'motion') => ({ title: 't', summary: '', speaker: '', mode: 'narration' as const, visual: '', narration: 'x', asset_ids: [], facts_used: [], render, mg_style });
  const p = { mg_style: a, mg_styles: `${a},${b},${c}` };
  assert.deepEqual(projectMgSlugs(p), [a, b, c]);
  assert.deepEqual(projectMgSlugs({ mg_style: a, mg_styles: 'nope,' + b }), [b]);
  const out = assignStyles({ title: '', synopsis: '', scenes: [mk(a), mk(a), mk('없는스타일'), mk('', 'video'), mk(b)] }, p).scenes.map(s => s.mg_style);
  assert.ok(out.every((s, i) => i === 3 ? s === '' : [a, b, c].includes(s!)));
  for (let i = 1; i < out.length; i++) if (out[i] && out[i - 1]) assert.notEqual(out[i], out[i - 1]);
  assert.deepEqual(assignStyles({ title: '', synopsis: '', scenes: [mk('x')] }, { mg_style: a, mg_styles: null }).scenes.map(s => s.mg_style), [a]);
});

test('모션그래픽 글자 편집: 글자만 뽑고, 고친 자리만 바뀐다', async () => {
  const { extractTexts, applyTexts } = await import('../../shared/motionText.ts');
  const html = `<!doctype html><html><head><title>무시</title><style>#a::after{content:"무시"}</style></head><body>
<div id="title"><span>한</span><span>양</span></div>
<!-- 주석 --><div id="list"><div>우왕 &amp; 최영</div><div>폐위</div></div>
<script>// '주석 글자'
const msg = "농민의 생활"; const sel = "#title";</script></body></html>`;
  const f = extractTexts(html);
  assert.deepEqual(f.map(x => [x.label, x.value]), [['#title', '한양'], ['#list', '우왕 & 최영'], ['#list', '폐위'], ['스크립트', '농민의 생활']]);
  assert.equal(applyTexts(html, f, {}), html);
  const out = applyTexts(html, f, { 0: '개경으로', 1: '<A> & B', 3: '그의 "말"' });
  assert.ok(out.includes('<span>개</span><span>경으로</span>'));
  assert.ok(out.includes('<div>&lt;A&gt; &amp; B</div><div>폐위</div>'));
  assert.ok(out.includes('const msg = "그의 \\"말\\"";'));
  assert.ok(out.includes('content:"무시"') && out.includes("// '주석 글자'"));
  const words = extractTexts(`<body><div id="a">사<span class="acc">불</span>가론</div><div id="b"><span class="n">9</span><span class="n">5</span><span class="k">경</span><span class="k">복</span></div></body>`);
  assert.deepEqual(words.map(x => x.value), ['사불가론', '95', '경복']);
});

import { retrieve, patternBlock, loadPatterns } from '../pipeline/rag.ts';
import { promptRequest } from '../pipeline/prompt.ts';
test('연출 패턴 검색: 카테고리당 1개, 충돌 패턴 제외, 프롬프트 요청에 연출 노트가 들어간다', async () => {
  const all = loadPatterns();
  assert.ok(all.length >= 15);
  const hits = await retrieve('위화도 회군, 장수의 결단이 대군을 움직이는 전환점', '실사', all);
  assert.ok(hits.length >= 3, '점수 기준에 걸려 비면 안 된다');
  assert.ok(hits.some(h => h.id === 'motion-army-turn' || h.id === 'cam-rush-in-then-aerial'));
  assert.equal(new Set(hits.map(h => h.category)).size, hits.length);
  for (const a of hits) for (const b of hits) assert.ok(!a.avoid_with.includes(b.id));
  assert.ok(patternBlock(hits).includes(hits[0].note));
  process.env.RAG = 'lexical';
  try { assert.deepEqual(await retrieve('qqqq zzzz', '실사', all), []); } finally { delete process.env.RAG; }
  assert.ok((await retrieve('실사 역사 재연 전반', '캐주얼', all)).every(h => h.id !== 'style-35mm-historical'), '프리셋이 다른 패턴 제외');
  const p = { id: 1, style: 'real', aspect: '16:9' } as any;
  const clip = { id: 1, text: '이성계는 위화도에서 회군을 결단했다.', duration_ms: 5000, ref_asset_ids: '[]', directing: '' } as any;
  const req = await promptRequest(p, { title: '위화도 회군', visual: '장수가 말머리를 돌리고 대군이 따른다', mode: 'narration', asset_ids: '[]' } as any, clip, []);
  assert.ok(req.hits.length > 0 && req.user.includes('## 연출 노트') && req.user.includes(req.hits[0].note));
  process.env.RAG = 'off';
  try { assert.ok(!(await promptRequest(p, undefined, clip, [])).user.includes('## 연출 노트')); } finally { delete process.env.RAG; }
});

import { splitRequest, searchRequest, planBlock, sceneNotes } from '../pipeline/rag.ts';
import { groundDirections } from '../pipeline/planner.ts';
test('연출 요청 → 연출 노트: 요청을 나눠 검색하고, 기획·프롬프트가 그 노트를 근거로 쓴다', async () => {
  const all = loadPatterns();
  assert.ok(all.every(p => p.note.startsWith('SETUP:')), '모든 패턴에 상세 노트');
  assert.deepEqual(splitRequest('[장면 1] 방식: 시댄스 영상\n촛불 아래 회의\n[장면 2] 방식: AI가 정함\n새벽 들판').map(x => x.label), ['장면 1', '장면 2']);
  assert.equal(splitRequest('비 오는 강가에서 결단. 마지막은 장중한 즉위식.').length, 2);
  const searches = await searchRequest('비 오는 강가에서 장수가 결단한다. 마지막은 장중한 즉위식.', '실사', all);
  const block = planBlock(searches);
  assert.ok(block.includes('direction_ids') && block.includes(searches[0].hits[0].note));
  const plan = await groundDirections({ title: 't', synopsis: 's', scenes: [
    { render: 'video', visual: '새 임금이 옥좌에 오른다', direction_ids: ['없는-노트'] }, { render: 'motion', visual: '연표', direction_ids: ['mood-solemn-ceremony'] },
  ] } as any, { notes: '', style: 'real' }, all);
  assert.ok(plan.scenes[0].direction_ids!.length > 0 && !plan.scenes[0].direction_ids!.includes('없는-노트'));
  assert.deepEqual(plan.scenes[1].direction_ids, []);
  const kept = await sceneNotes({ chosen: ['light-night-fire', 'hf-light-night-fire'], scene: '아무 장면', preset: '실사' }, all);
  assert.deepEqual(kept.map(p => p.id), ['hf-light-night-fire'], '기획 때 고른 노트를 그대로 쓴다');
});

import { candidates, loadExamples } from '../pipeline/rag.ts';
test('연출 노트 후보: 카테고리마다 최대 3개, 모든 패턴에 예시 장면 문장이 있다', async () => {
  const all = loadPatterns(), examples = loadExamples();
  assert.deepEqual(all.filter(p => p.category !== 'style' && !examples.get(p.id)?.length).map(p => p.id), []);
  const got = await candidates('거사를 앞두고 몇 사람이 촛불에 모여 모의한다', '실사', all);
  for (const c of new Set(got.map(h => h.category))) assert.ok(got.filter(h => h.category === c).length <= 3);
  assert.ok(got.some(h => h.id === 'hf-light-candle-table'));
});
