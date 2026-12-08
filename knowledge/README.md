# 연출 지식베이스

- `patterns/<category>/` 검색 대상인 **연출 패턴**. `when_to_use`(한글)를 검색하고 `snippet`(영어)을 프롬프트에 쓴다.
- `sources/higgsfield/` 원자료(소개글, 영상 1개의 프롬프트, 썸네일). 검색 대상이 아니며 서비스에 그대로 넣지 않는다.
- `permission/` Higgsfield 승인 메일 원본을 보관한다.

## 영상 생성에 적용되는 방식
1. **기획**: 사용자의 "만들고 싶은 이야기 · 연출" 입력을 장면 블록·문장 단위로 나눠 패턴을 검색한다. Claude는 검색된 `## 연출 노트`를 근거로 장면 묘사를 쓰고 근거 노트 id를 남긴다 (`scenes.direction_ids`, 기획 화면에 표시).
2. **영상 프롬프트**: 같은 노트의 전문을 다시 넣는다. 클립의 디렉팅 메모가 있으면 그걸로 새로 검색한 노트가 우선한다. 장면 묘사를 고치면 새 묘사로 다시 검색한다.

원문 프롬프트는 검색하지 않는다. Higgsfield 답장이 RAG 대상을 "팀이 직접 쓴 연출 노트"로 적었기 때문이다.

- 검색은 **의미 임베딩**(`multilingual-e5-small`, 로컬 실행)이다. 우리 장면 문장으로 **파인튜닝한 모델**(`data/models/e5-history/`)이 있으면 그것을, 없으면 원본 + 어댑터(`adapter.json`)를 쓴다. 모델이 없으면 글자 2-gram TF-IDF로 대신한다.
- 처음 한 번 `node scripts/fetch-embed-model.ts` (약 140MB, `data/models/`).
- 점수는 패턴 설명과 **예시 장면 문장**(`eval/train.json`, `train_hf.json`) 중 가장 비슷한 3개의 평균이다. 새 패턴을 만들면 예문도 함께 추가해야 잘 뽑힌다.
- 기획 단계는 카테고리마다 후보 3개를 Claude에게 주고 고르게 한다. 프롬프트 단계에서 새로 검색할 때는 1개씩 쓴다.
- 시댄스 프롬프트에만 적용된다. 모션그래픽, 오프라인 템플릿에는 적용되지 않는다.
- `RAG=off`로 끈다. 고른 패턴은 프로젝트 로그에 `연출 패턴 적용: …`으로 남는다.
- `npm run finetune` 모델 파인튜닝 (`eval/finetune.py`). 처음 한 번 `uv venv data/venv-embed && uv pip install --python data/venv-embed/bin/python torch transformers onnx onnxruntime`
- 파인튜닝은 `eval/train.json`·`train_hf.json`과 Higgsfield 원자료의 소개글·프롬프트 문장을 쓴다. 이 모델은 비상업 용도로만 쓴다.
- `npm run tune` 어댑터 학습 (원본 모델용, 우리 패턴만)
- `data/`는 저장소에 올라가지 않으므로 팀원은 `npm run finetune`을 직접 실행하거나 `data/models/e5-history/`를 복사받는다.
- `npm run eval` 검색 평가 (`eval/test.json`). 학습·시험 문장 모두 AI가 패턴을 보고 작성한 것이라, 팀원이 따로 쓴 문장으로 다시 재야 믿을 수 있다.

## 원자료 한 건 추가하기
1. `sources/higgsfield/_template.md`를 복사해 `프로젝트이름.md`로 저장하고 채운다. `method`에는 `manual` 또는 `ai-assisted-low-rate`를 적는다.
2. 썸네일은 `sources/higgsfield/thumbnails/`에 둔다.
3. 원자료를 우리 말로 분석해 `patterns/`에 패턴을 만든다. `source_type: higgsfield`, `source_ref`에는 URL과 제작자를 적는다.
4. `node knowledge/check.mjs`

## Higgsfield 사용 조건 (받은 답장 기준)
- 공개 커뮤니티 프로젝트 최대 60개, 비상업 대학 캡스톤에 한함
- 모델 학습·파인튜닝 허용 (세 번째 답장). 단, 자료와 그것으로 학습한 모델의 **상업적 사용 금지**
- 보고서와 최종 발표에 **Higgsfield** 출처 표기
- 수집은 손으로 또는 AI 보조 도구의 저속 자동 수집 (두 번째 답장)
- 요청이 오면 해당 원자료와 패턴을 삭제
