// 프롬프트 검증 규칙 — 자막 생성 금지, 이미지 태깅 유지, 스타일 분기, 폴백 단계별 레퍼런스
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildTemplatePrompt, checkPrompt, clipRefs } from '../pipeline/prompt.ts';
import type { Asset, Clip, Project, Scene } from '../db.ts';

const asset = (id: number, role: string, note = ''): Asset => ({ id, project_id: 1, role, path: `/x/${id}.jpg`, filename: `${id}.jpg`, mime: 'image/jpeg', note });
const assets = [asset(1, 'background', '경복궁 근정전'), asset(2, 'person', '세종 어진'), asset(3, 'costume', '곤룡포·익선관'), asset(4, 'artifact', '훈민정음 해례본')];
const project = (style: string) => ({ id: 1, style, aspect: '16:9' } as Project);
const scene = (mode = 'narration') => ({ id: 1, asset_ids: '[1,2,3,4]', mode, visual: '세종이 집현전에서 학자들과 문자를 논의한다', title: '창제', summary: '' } as Scene);
const clip = { id: 1, seq: 1, text: '1443년 세종은 훈민정음을 창제하였다.', duration_ms: 5200, alignment_json: null, ref_asset_ids: null, directing: '' } as unknown as Clip;

test('레퍼런스 순서: 인물 → 복식 → 유물 → 배경', () => {
  assert.deepEqual(clipRefs(clip, scene(), assets).images.map(a => a.role), ['person', 'costume', 'artifact', 'background']);
});

test('폴백 단계: 1단계는 인물 사진 제외, 2단계는 레퍼런스 없음', () => {
  assert.ok(!clipRefs(clip, scene(), assets, 1).images.some(a => a.role === 'person'));
  assert.equal(clipRefs(clip, scene(), assets, 2).images.length, 0);
});

for (const style of ['casual', 'real', 'anime']) {
  test(`템플릿 프롬프트(${style})는 체크리스트를 통과한다`, () => {
    for (const level of [0, 1, 2]) {
      const refs = clipRefs(clip, scene(), assets, level);
      const { prompt_text } = buildTemplatePrompt(project(style), scene(), clip, refs, level);
      assert.deepEqual(checkPrompt(prompt_text, refs), [], `level ${level}`);
    }
  });
}

test('스타일 분기: 프리셋마다 Style 문장이 다르다', () => {
  const s = ['casual', 'real', 'anime'].map(st => buildTemplatePrompt(project(st), scene(), clip, clipRefs(clip, scene(), assets)).prompt_text.match(/^Style: (.*)$/m)![1]);
  assert.equal(new Set(s).size, 3);
  assert.match(s[1], /Photorealistic/); assert.match(s[2], /2D cel animation/);
});

test('인물 대사 클립은 @Audio 1 립싱크, 내레이션 클립은 @Audio 없음', () => {
  const refs = clipRefs(clip, scene('character'), assets);
  const p = buildTemplatePrompt(project('real'), scene('character'), clip, refs).prompt_text;
  assert.match(p, /@Audio 1/);
  assert.deepEqual(checkPrompt(p, refs, { character: true }), []);
  assert.ok(checkPrompt(p, refs, { character: false }).some(i => i.includes('@Audio')));
});

test('체크리스트: 자막 금지 누락·태그 공백 누락·번호 건너뜀을 잡는다', () => {
  const bad = `Total: 6s / Single continuous shot / 16:9 aspect ratio.\n\nStyle: cinematic.\n\nReference: @Image1 is the king. @Image 3 is a palace.\n\n[0:00-0:06] slow push.\n\n[Audio] wind.\n\nConstraints: none.`;
  const issues = checkPrompt(bad, { images: assets.slice(0, 2), videos: [] });
  assert.ok(issues.some(i => i.includes('자막 금지')));
  assert.ok(issues.some(i => i.includes('공백')));
  assert.ok(issues.some(i => i.includes('연속')));
});

// ── 섹션형 프롬프트 (규칙 파일의 완성 예시가 곧 기준 — 예시가 검증을 통과해야 한다) ──
import fs from 'node:fs';
import path from 'node:path';
const DIALOGUE = '여러분, 세종입니다. 오늘도 야근 중이에요. 많이 피곤하지만... 조선의 백성들을 위해 열심히 만들고 있는 중입니다.';
const exemplar = () => fs.readFileSync(path.join(import.meta.dirname, '../pipeline/rules/seedance_sections.md'), 'utf8').match(/```\n(SCENE CONTEXT[\s\S]*?)\n```/)![1];
const three = { images: [asset(2, 'person'), asset(4, 'artifact'), asset(1, 'background')], videos: [] };

test('섹션형 완성 예시는 체크리스트를 통과한다', () => {
  assert.deepEqual(checkPrompt(exemplar(), three, { character: true, dialogue: DIALOGUE }), []);
});

test('섹션형: 대사가 한 글자라도 다르면 잡는다', () => {
  const bad = exemplar().replaceAll('야근 중이에요', '야근 중입니다');
  assert.ok(checkPrompt(bad, three, { character: true, dialogue: DIALOGUE }).some(i => i.includes('대사 원문')));
});

test('섹션형: 필수 섹션 누락·내레이션 클립의 DIALOGUE·@Audio를 잡는다', () => {
  const noCam = exemplar().replace(/^CAMERA$/m, 'CAM');
  assert.ok(checkPrompt(noCam, three, { character: true, dialogue: DIALOGUE }).some(i => i.startsWith('CAMERA 섹션')));
  const narr = checkPrompt(exemplar(), three, { character: false });
  assert.ok(narr.some(i => i.includes('DIALOGUE')) && narr.some(i => i.includes('@Audio')));
});

test('섹션형: 이미지가 모자라거나 번호가 건너뛰면 잡는다', () => {
  assert.ok(checkPrompt(exemplar(), { images: three.images.slice(0, 2), videos: [] }, { character: true, dialogue: DIALOGUE }).some(i => i.includes('@Image 3까지')));
});
