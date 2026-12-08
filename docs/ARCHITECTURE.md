# 시스템 구조와 역할 분담

AI 역사 교육 영상 자동 제작 플랫폼의 구조도, 모듈별 기능 명세, 팀 역할 분담, 운영 방법을 정리한다.
(수행계획서 양식의 "시스템 구조도 · 모듈별 기능 명세서 · 프로젝트 역할 분담"에 대응)

## 1. 시스템 구조도

```
 ┌──────────────────────── 브라우저 (React SPA) ───────────────────────┐
 │  로그인 · 프로젝트 목록/입력 · 진행 현황(SSE) · 기획서 편집 · 타임라인 에디터 · 관리자 │
 └───────────────▲──────────────────────────────────────┬─────────────┘
                 │ HTTPS (세션 쿠키)                      │ SSE (진행 스트림)
        ┌────────┴────────┐                              │
        │  nginx (선택)   │ 리버스 프록시 · 업로드 한도 · 버퍼링 끔(SSE)
        └────────┬────────┘
 ┌───────────────▼──────────────────── API 서버 (Node.js) ────────────────────────┐
 │ ① 요청 ID → 보안 헤더 → CORS/Origin → 속도 제한 → 인증(세션) → 권한(소유자/관리자)  │
 │ ② 본문 읽기(크기 제한) → 스키마 검증 → 핸들러 → 통일된 JSON 오류 응답              │
 │                                                                                │
 │  modules/auth      가입·로그인·세션·비밀번호        modules/admin   사용자·감사 로그·통계  │
 │  modules/projects  프로젝트·자료·씬·클립·타임라인·렌더·SSE   modules/system  health·metrics·OpenAPI │
 │  core/             라우터·검증·로거·메트릭·속도제한·SSE·정적 서빙                        │
 └───────┬─────────────────────┬──────────────────────────────┬───────────────────┘
         │ SQL                 │ 파일                          │ 작업 호출
 ┌───────▼───────┐    ┌────────▼────────┐          ┌──────────▼───────────────────────┐
 │ SQLite (WAL)  │    │ storage/ (DATA) │          │ pipeline/  (AI 프로덕트)          │
 │ 마이그레이션 6 │    │ 업로드·TTS·영상  │          │ 기획 → 대본 → 15초 분할 → TTS →    │
 │ users·sessions│    │ 내용 해시 중복제거│          │ 프롬프트 → 영상 → 타임라인 → FFmpeg │
 │ projects …    │    └─────────────────┘          └───┬─────────┬─────────┬──────────┘
 └───────────────┘                                     │         │         │
                                                  Claude API  ElevenLabs  Runway(Seedance 2.5)
```

## 2. 역할 분담 (프론트 2 · 백엔드 2 · AI 프로덕트 1)

| 역할 | 담당 영역 | 주요 파일 | 결과물 |
|---|---|---|---|
| **백엔드 A — API 서버·인증·보안** | HTTP 서버 파이프라인, 라우팅, 요청 검증, 로그인·세션·권한, 속도 제한, CORS, 감사 로그, API 문서 | `server/app.ts` `server/core/*` `server/modules/auth/*` `server/modules/admin/*` `server/modules/access.ts` | REST API 47개, OpenAPI 명세, 보안 테스트 |
| **백엔드 B — 데이터·작업·운영** | DB 스키마·마이그레이션, 저장소, 업로드 처리, 렌더 작업 이력, SSE 스트림, 상태 확인·지표, 배포·백업·CLI | `server/db/*` `server/storage/*` `server/modules/projects/*` `server/modules/system/*` `server/cli.ts` `Dockerfile` `docker-compose.yml` `deploy/*` | 마이그레이션 6개, readiness/metrics, Docker 배포 |
| **프론트 A — 서비스 화면** | 로그인·가입, 프로젝트 목록(검색·필터·정렬·페이지·복제), 새 프로젝트 입력, 진행 현황(SSE), 기획서·대본 편집, 관리자 화면, 알림 | `web/src/pages/*` `web/src/auth.tsx` `web/src/hooks/*` `web/src/components/*` | 7개 화면, 인증 흐름 |
| **프론트 B — 타임라인 에디터** | 멀티트랙 타임라인, 프리뷰(Canvas), 클립 나누기·복제·트림·전환, 실제 파형·썸네일, 단축키, 우클릭 메뉴, 실행 취소, 자동 저장 | `web/src/editor/*` `shared/timeline.ts` | 나누기·복제·트림·전환·실행 취소·단축키·우클릭 메뉴·확대·파형·썸네일, 공유 타임라인 모델 |
| **AI 프로덕트 — 생성 파이프라인** | 사료 기반 기획·대본(Claude), 15초 분할, TTS, 영상 프롬프트·체크리스트, Runway 우회 사다리, 사진 모션, (예정) 코드 모션그래픽·장면 분류기 | `server/pipeline/*` | 자동 생성 파이프라인, 비용 절감 장치 |

경계 규칙: 프론트는 `/api/*`와 `shared/timeline.ts`만 쓰고, 백엔드는 `pipeline/`을 함수로만 호출한다. 파이프라인은 HTTP를 모른다.

## 3. 모듈별 기능 명세

| 모듈 | 기능 | 입력 | 출력 |
|---|---|---|---|
| `core/router` | 메서드+경로 패턴 매칭, 405 판별, 중복 등록 거부 | 요청 메서드·경로 | 라우트 + 경로 변수 |
| `core/validate` | 본문 스키마 검증(필수·형식·범위·열거), 알 수 없는 필드 제거 | 스키마, JSON | 정제된 값 또는 400(항목별 사유) |
| `core/rateLimit` | 키(IP)별 1분 고정 창 제한, Retry-After 계산 | IP | 허용/거절 |
| `core/metrics` | 요청 수·지연 히스토그램·게이지, Prometheus 텍스트 | 이벤트 | `/api/metrics` |
| `core/openapi` | 라우트 선언에서 OpenAPI 3 명세와 문서 페이지 생성 | 라우트 테이블 | `/api/openapi.json` `/api/docs` |
| `core/sse` | Server-Sent Events 스트림 열기·하트비트·정리 | 요청 | 이벤트 스트림 |
| `modules/auth` | scrypt 해시, 세션 발급(토큰 해시 저장), 비밀번호 정책, 기기 목록·폐기 | 이메일·비밀번호 | 세션 쿠키 / Bearer 토큰 |
| `modules/access` | 프로젝트 소유자·관리자 판별, 씬·클립·자료 → 프로젝트 역추적 | 사용자, 대상 id | 허용 또는 404 |
| `modules/projects` | 프로젝트 CRUD·복제·목록 질의, 업로드 검증, 타임라인 저장·렌더, 진행 스트림 | 요청 | 프로젝트 뷰(JSON) |
| `storage` | 경로 이탈 차단, 파일 저장·삭제, SHA-256, 용량 집계 | 버퍼 | 저장 경로·해시 |
| `db/migrate` | 번호 순 마이그레이션, 트랜잭션 적용, 변경(drift) 감지 | 마이그레이션 목록 | 적용 이력 |
| `pipeline/motion` · `pipeline/lemo/*` | 모션그래픽 스타일 66종(Lemo-Opuscar STYLE.md·DIRECTOR.md)을 지침으로 Claude가 HyperFrames 구성(HTML+GSAP)을 쓰고, `hyperframes check`로 검사(실패 시 1회 수정)한 뒤 `hyperframes render`로 mp4 생성. 영상 모델·Runway 크레딧 0, 사료 사진은 원본 그대로 | 스타일 slug, 클립 내레이션·타이밍·사진 | 클립 mp4(`takes.source='motion'`) |
| `pipeline/*` | 기획→대본→클립→TTS→프롬프트→영상→타임라인→내보내기 | 사료·사진·스타일 | 클립·최종 mp4·SRT |

## 4. 데이터 모델

```mermaid
erDiagram
  users ||--o{ sessions : has
  users ||--o{ projects : owns
  projects ||--o{ assets : has
  projects ||--o{ scenes : has
  scenes ||--o{ clips : has
  clips ||--o{ takes : has
  projects ||--|| timelines : has
  projects ||--o{ events : logs
  projects ||--o{ render_jobs : renders
  users ||--o{ audit_log : acts
```

- `users` 이메일(대소문자 무시, 유일)·권한(admin/user)·비활성화, `sessions` 토큰 SHA-256·만료·IP·UA
- `projects.user_id` 소유자 — 로그인 도입 전 프로젝트는 첫 관리자가 넘겨받는다
- `assets.sha256` 같은 파일 중복 업로드 방지, `render_jobs` 내보내기 이력(서버 재시작 시 중단 작업은 실패 처리)
- `audit_log` 로그인·프로젝트 생성/삭제·생성 시작·내보내기·권한 변경 기록

## 5. 인증·권한

- 가입: 첫 가입자는 관리자, 이후는 일반 사용자(`ALLOW_SIGNUP=false`로 닫을 수 있음). 비밀번호는 8자 이상 + 글자·숫자
- 세션: 무작위 32바이트 토큰, 서버에는 SHA-256만 저장. HttpOnly + SameSite=Lax 쿠키(영상 `<video>` 요청에도 자동 적용) 또는 `Authorization: Bearer`
- 권한 3단계: 공개 / 로그인 / 관리자. 프로젝트 하위 자원은 소유자만 — 남의 자원은 404로 응답해 존재 여부도 숨긴다
- 미디어(`/media/…`)도 프로젝트 소유 확인 후 전달, 저장소 밖 경로(`..`) 차단
- 로그인 시도 제한(분당 10회), 존재하지 않는 계정도 같은 시간·같은 메시지로 응답
- 변경 요청의 Origin 검사, 보안 헤더(nosniff, frame deny, CSP는 운영 모드)
- 비밀번호 변경 시 다른 기기 세션 폐기, 계정 비활성화 시 모든 세션 폐기

## 6. API 개요 (전체 목록은 서버의 `/api/docs`, 명세는 `/api/openapi.json`)

| 영역 | 엔드포인트 |
|---|---|
| 인증 | `POST /api/auth/signup` `login` `logout` `password` · `GET /api/auth/me` `status` `sessions` · `DELETE /api/auth/sessions/:id` |
| 프로젝트 | `GET/POST /api/projects` · `GET/PUT/DELETE /api/projects/:id` · `POST …/duplicate` |
| 파이프라인 | `POST …/run` `stop` · `PUT …/script` · `GET …/stream`(SSE) · `GET …/jobs` |
| 자료·씬·클립 | `POST …/upload` · `PUT/DELETE /api/assets/:id` · `PUT /api/scenes/:id` `…/merge` `…/delete` `…/resplit` · `PUT /api/clips/:id` `…/regenerate` `…/upload-video` `…/take` |
| 타임라인 | `PUT …/timeline` · `POST …/timeline/sync` `…/render` |
| 관리자 | `GET /api/admin/users` `audit` `stats` · `PATCH /api/admin/users/:id` |
| 운영 | `GET /api/healthz` `readyz` `metrics` `openapi.json` `docs` |

오류 응답은 항상 `{ "error": 사람이 읽는 메시지, "code": 기계가 읽는 코드, "requestId": 추적 ID, "details"?: … }` 형태이고, 응답 헤더 `X-Request-Id`로 서버 로그와 연결된다.

## 7. 운영

| 환경변수 | 기본값 | 설명 |
|---|---|---|
| `AUTH_REQUIRED` | `true` | `false`면 로그인 없이 쓰는 로컬 개발 모드(모두 관리자) |
| `ALLOW_SIGNUP` | `true` | 첫 관리자 이후 자유 가입 허용 |
| `SESSION_TTL_DAYS` | `7` | 세션 유지 기간(사용할 때마다 연장) |
| `COOKIE_SECURE` / `TRUST_PROXY` | `false` | HTTPS 뒤 운영 / 프록시의 `X-Forwarded-For` 신뢰 |
| `CORS_ORIGINS` | 없음 | 허용할 다른 출처(쉼표 구분) |
| `RATE_LIMIT_AUTH_PER_MIN` / `RATE_LIMIT_API_PER_MIN` | `10` / `900` | IP당 분당 요청 한도 |
| `MAX_UPLOAD_MB` / `MAX_JSON_KB` | `200` / `2048` | 업로드·JSON 본문 한도 |
| `LOG_LEVEL` | `info` | debug·info·warn·error (운영은 한 줄 JSON 로그) |
| `METRICS_PUBLIC` | `false` | `/api/metrics`를 로그인 없이 열지 |

잘못된 값은 서버가 뜨기 전에 어떤 항목이 왜 틀렸는지 알려 준다.

```bash
npm run migrate:status                 # 마이그레이션 적용 현황
npm run migrate                        # 대기 중인 마이그레이션 적용 (서버 시작 때도 자동)
npm run user:create -- a@b.kr pass1234 admin
npm run user:list
npm run db:backup -- backup.db         # 실행 중에도 가능한 일관된 백업(VACUUM INTO)
docker compose up -d --build           # app + nginx
curl localhost:8080/api/readyz         # DB·저장소·FFmpeg·마이그레이션 점검
```

종료 신호(SIGTERM/SIGINT)를 받으면 새 요청을 거절하고, 진행 중인 파이프라인에 중지를 요청하고, 열린 연결을 정리한 뒤 DB를 닫는다. 재시작하면 끝나지 못한 파이프라인·렌더 작업은 자동으로 정리된다.

## 8. 테스트 (총 48개)

| 파일 | 개수 | 내용 |
|---|---|---|
| `foundation.test.ts` | 10 | 마이그레이션(빈 DB·기존 DB·롤백·drift)·설정 검증·스키마 검증·라우터·속도 제한·비밀번호·OpenAPI·지표 |
| `api.test.ts` | 19 | 실제 HTTP 서버: 가입·로그인·세션 폐기·소유권 격리·목록 질의·검증·업로드 한도·미디어 접근/Range·타임라인 위변조 차단·복제·SSE·관리자·감사 로그·지표·속도 제한·Origin/CORS·개발 모드 |
| `pipeline.test.ts` | 4 | 입력→최종 mp4 통합, 클립 나누기·복제 후 내보내기, 단계별 재생성, Runway 우회 |
| `unit.test.ts` `prompt.test.ts` | 15 | 15초 분할·헤더·사료 대조·자막 큐·프롬프트 체크리스트 |
