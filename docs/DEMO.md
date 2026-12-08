# 데모 버전 (서버 없이 화면만 보여 주기)

서버·DB·외부 API 없이 **화면 흐름만** 보여 주는 정적 빌드입니다. 실제 영상은 만들지 않고, 크레딧도 쓰지 않습니다.

- 로그인: 이메일·비밀번호 아무거나 입력해도 들어갑니다.
- 프로젝트 목록·기획서·타임라인 에디터: 실제로 만들어 둔 훈민정음 영상 2건의 데이터를 씁니다.
- 새 영상 만들기 → 30초짜리 모의 진행(기획 → 클립 → 타임라인 → 합성) 후 샘플 에디터로 이동합니다.
- 데이터는 브라우저 메모리에만 있어서 새로고침하면 처음 상태로 돌아갑니다.

## 만들기

```bash
npm run build:demo        # web/dist-demo 생성 (VITE_DEMO=1)
npm run demo:data         # 샘플 데이터를 다시 뽑고 싶을 때만 (실제 DB의 완료된 프로젝트 → web/src/demo/fixtures.json, web/public/demo/media)
```

## Vercel 배포

```bash
cd web/dist-demo
npx vercel            # 로그인 후 안내를 따르면 xxx.vercel.app 주소가 나옵니다
npx vercel --prod     # 고정 주소로 올릴 때
# 다시 빌드하면 dist-demo 안의 연결 정보(.vercel)가 지워진다. 기존 주소에 덮어 올리려면 먼저 연결:
npx vercel link --yes --project history-now-demo
npx vercel --prod
```

해시 라우팅(`#/…`)이라 별도 리다이렉트 설정은 필요 없습니다.
