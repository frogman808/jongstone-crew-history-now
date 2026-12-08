# 연출 입력 → 자동 기획 → 모션그래픽 + 시댄스 → 줌 전환 편집

사용자가 하는 일: **이미지(역할·용도 설명) + 연출 요청(뭉뚱그려도 됨) + 모션그래픽 스타일**.

| 단계 | 하는 일 | 코드 |
|---|---|---|
| 1. 기획 | 연출 요청을 최우선으로 따라 장면을 나누고, 장면마다 `render`(video=시댄스 / motion=모션그래픽), 대사(narration), 이미지 배정을 정한다. 사용자가 쓴 대사는 한 글자도 바꾸지 않는다 | `pipeline/planner.ts` (SYSTEM의 "연출 요청" 절) |
| 2. 분배 | TTS 뒤 실제 길이로 결정: 시댄스는 전체의 15~20%(20%는 상한, 480p로 생성). 인물 립싱크 → 기획서의 video 씬 순으로 배정하고, 긴 씬은 앞 문장을 잘라 짧은 컷으로 만든다. 넘치는 인물 대사는 립싱크 없이 모션그래픽 | `pipeline/mix.ts` |
| 3. 모션그래픽 | 장면별 HyperFrames 컴포지션을 Claude가 작성 → 검사 → 렌더 | `pipeline/motion.ts` |
| 4. 시댄스 | 정제된 섹션형 프롬프트(SCENE CONTEXT … POSITIVE CONSTRAINTS)를 쓰고 자동 검증 후, 이미지·음성(@Audio)과 함께 Runway로 생성 | `pipeline/prompt.ts`, `rules/seedance_sections.md`, `pipeline/video.ts` |
| 5. 편집 | 타임라인을 자동 조립. 모션그래픽 ↔ 시댄스 경계는 **줌 전환**(앞 클립 확대 → 다음 클립 줌아웃), 같은 종류의 씬 경계는 페이드 | `shared/timeline.ts`, `pipeline/render.ts`, `web/src/editor/*` |

## 프롬프트 자동 검증 (생성 전에 막는 것)
- 필수 섹션 12개, DIALOGUE(대사 클립)
- 대사 원문이 DIALOGUE·ACTION TIMING·AUDIO·POSITIVE CONSTRAINTS에 따옴표째 3회 이상, 한 글자도 다르지 않게
- `@Image N` 번호 연속·선택한 이미지 수 이내, 대사 클립은 `@Audio 1`, 내레이션 클립에는 없음
- 자막·글자 금지, 단일 컷 명시, 길이 상한
- 위반하면 지적을 돌려주고 1회 다시 쓴다. 클립 상세에서 프롬프트를 직접 고치면 같은 검사가 다시 돈다

`PROMPT_FORMAT=legacy` 로 예전 Total:/Style: 형식으로 되돌릴 수 있다.

## 한계 (확인된 것 / 아닌 것)
- 프롬프트 구조·대사 일치·태그 규칙은 자동 검증한다. **영상 결과물의 품질(얼굴 유사도, 책 글자 보존, 립싱크)은 Runway가 생성해 봐야 알 수 있다** — 클립 상세에서 프롬프트를 고쳐 다시 생성하거나 테이크를 비교한다.
- 줌 전환은 편집기 미리보기와 내보내기가 같은 수식(`zoomScale` / `zoomFilter`)을 쓴다. 전환 길이 0.5초, 최대 1.25배 (`ZOOM_SEC`, `ZOOM_MAX`).
