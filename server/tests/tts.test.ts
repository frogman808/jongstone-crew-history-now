// TTS 대본 정리 규칙 · 목소리 선택
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prepareTtsText, sino, spokenText, remapAlignment } from '../pipeline/ttsText.ts';
import { resolveCharVoice, CHARACTER_VOICES, NARRATION_VOICES } from '../pipeline/voices.ts';
import { applyBlocks } from '../pipeline/planner.ts';

test('한자어 수: 만·억 묶음 사이에 띄어 쓴다', () => {
  assert.equal(sino(1443), '천사백사십삼'); assert.equal(sino(109000), '십만 구천'); assert.equal(sino(50000), '오만');
  assert.equal(sino(128), '백이십팔'); assert.equal(sino(256), '이백오십육'); assert.equal(sino(100000000), '일억');
});

test('날짜·금액·단위: 규칙 문서의 예시와 같게', () => {
  assert.equal(prepareTtsText('5만 원'), '오만 원.');
  assert.equal(prepareTtsText('109,000원이에요'), '십만 구천 원이에요.');
  assert.equal(prepareTtsText('12월 25일'), '십이월 이십오일.');
  assert.equal(prepareTtsText('3개월, 2년'), '삼 개월, 이 년.');
  assert.equal(prepareTtsText('50%'), '오십 퍼센트.');
  assert.equal(prepareTtsText('128GB와 256GB'), '백이십팔기가와 이백오십육기가.');
  assert.match(prepareTtsText('1443년(세종 25년) 훈민정음을 만들었다'), /^천사백사십삼 년, 세종 이십오 년, 훈민정음을 만들었다\.$/);
});

test('범위와 괄호: 에서로 풀고 조사가 붙으면 쉼표를 넣지 않는다', () => {
  assert.equal(prepareTtsText('세종(1397~1450)은 왕이다.'), '세종, 천삼백구십칠에서 천사백오십은 왕이다.');
});

test('기호 제거·문장 끝 마침표·문단 쉼', () => {
  assert.equal(prepareTtsText('"나라의 말이 *달라* 통하지 않으므로"'), '나라의 말이 달라 통하지 않으므로.');
  assert.equal(prepareTtsText('첫 문단입니다\n\n둘째 문단입니다.'), '첫 문단입니다.\n\n둘째 문단입니다.');
  assert.equal(prepareTtsText('한 줄\n이어서'), '한 줄 이어서.');
});

test('감정 태그는 음성에는 남고 자막·프롬프트 대사에서는 빠진다', () => {
  assert.equal(prepareTtsText('[sighs] 많이 피곤하지만... 열심히 하고 있어요.'), '[sighs] 많이 피곤하지만... 열심히 하고 있어요.');
  assert.equal(spokenText('[sighs] 1443년에 만들었다.'), '천사백사십삼 년에 만들었다.');
  assert.equal(prepareTtsText('[지문입니다] 안녕하세요.'), '안녕하세요.');
});

test('자막용 타임스탬프 옮기기: 길이가 달라도 시작·끝 시각을 유지한다', () => {
  const spoken = '천사백사십삼 년', al = { characters: [...spoken], character_start_times_seconds: [...spoken].map((_, i) => i * 0.1), character_end_times_seconds: [...spoken].map((_, i) => (i + 1) * 0.1) };
  const r = remapAlignment(al, '1443년');
  assert.equal(r.characters.length, 5); assert.equal(r.character_start_times_seconds[0], 0); assert.ok(Math.abs(r.character_end_times_seconds.at(-1)! - 0.8) < 1e-9);
});

test('목소리: 나레이션 2종, 인물 6종, 프로젝트 선택 > 씬 기획 > 기본', () => {
  assert.equal(NARRATION_VOICES.length, 2); assert.equal(Object.keys(CHARACTER_VOICES).length, 6);
  assert.equal(resolveCharVoice('young_f', null), CHARACTER_VOICES.young_f.id);
  assert.equal(resolveCharVoice('young_f', 'child_m'), CHARACTER_VOICES.child_m.id);
  assert.equal(resolveCharVoice(null, null), CHARACTER_VOICES.mid_m.id);
  assert.equal(resolveCharVoice('none', 'ORfDxGni2FpVI9mXoZhY'), 'ORfDxGni2FpVI9mXoZhY');
});

test('블록에서 고른 인물 목소리가 해당 대사 씬에 적용된다', () => {
  const sc = (block: number, mode: 'narration' | 'character', voice: string) => ({ title: 't', summary: '', speaker: 's', mode, visual: '', narration: 'x', asset_ids: [], facts_used: [], render: 'video' as const, block, voice });
  const plan = { title: 't', synopsis: '', scenes: [sc(1, 'character', 'mid_m'), sc(2, 'narration', 'none')] };
  const notes = '[장면 1] 방식: 시댄스 영상 | 목소리: 젊은 여자[young_f] | 내용: a\n[장면 2] 방식: 모션그래픽 | 목소리: 젊은 여자[young_f] | 내용: b';
  const out = applyBlocks(plan, { notes }, []);
  assert.deepEqual(out.scenes.map(s => s.voice), ['young_f', 'none']);
});

// ── 필요한 이미지 요청 ──
import { normalizeNeeds, pendingNeeds, parseNeeds, MAX_NEEDS_PER_SCENE } from '../pipeline/needs.ts';
import { finalizeNeeds } from '../pipeline/planner.ts';

test('이미지 요청 정리: 역할 검사·중복 제거·개수 제한·번호', () => {
  const n = normalizeNeeds([
    { role: 'person', label: '세종 어진', why: '얼굴 고정', required: true }, { role: 'person', label: '세종 어진', why: '중복' },
    { role: 'weird', label: '해례본 펼친 면', required: false }, { role: 'background', label: '' },
    ...Array.from({ length: 6 }, (_, i) => ({ role: 'other', label: `기타 ${i}` })),
  ]);
  assert.equal(n.length, MAX_NEEDS_PER_SCENE); assert.deepEqual(n.map(x => x.id), ['n1', 'n2', 'n3', 'n4']);
  assert.equal(n[1].role, 'other'); assert.equal(n[0].required, true);
});

test('다시 기획해도 이미 올린 이미지·건너뜀 표시는 유지된다', () => {
  const first = normalizeNeeds([{ role: 'person', label: '세종 어진', required: true }]); first[0].asset_id = 7;
  assert.equal(normalizeNeeds([{ role: 'person', label: '세종 어진', required: true }], first)[0].asset_id, 7);
});

test('대기 목록: 올렸거나 건너뛴 칸은 빠지고 나머지가 남는다', () => {
  const needs = normalizeNeeds([{ role: 'person', label: 'a' }, { role: 'artifact', label: 'b' }, { role: 'background', label: 'c' }]);
  needs[0].asset_id = 3; needs[2].skipped = true;
  const left = pendingNeeds([{ id: 1, ord: 2, title: '씬', needs_json: JSON.stringify(needs) }, { id: 2, ord: 3, title: '없음', needs_json: '[]' }]);
  assert.deepEqual(left.map(x => x.need.label), ['b']);
  assert.deepEqual(parseNeeds('깨진 json'), []);
});

test('요청 모드가 꺼져 있으면 비우고, 이미 가진 역할은 다시 묻지 않는다', () => {
  const sc = (ids: number[], needs: any[]) => ({ title: 't', summary: '', speaker: '', mode: 'narration' as const, visual: '', narration: 'x', asset_ids: ids, facts_used: [], needs });
  const plan = { title: 't', synopsis: '', scenes: [sc([1], [{ role: 'person', label: 'a' }, { role: 'artifact', label: 'b' }])] };
  assert.deepEqual(finalizeNeeds(plan, { ask_assets: 0 }, [{ id: 1, role: 'person' }]).scenes[0].needs, []);
  assert.deepEqual(finalizeNeeds(plan, { ask_assets: 1 }, [{ id: 1, role: 'person' }]).scenes[0].needs!.map(n => n.label), ['b']);
});
