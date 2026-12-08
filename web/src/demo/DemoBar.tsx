import { DEMO } from './mock';

// 데모 빌드에서만 보이는 안내 — 실제 생성이 아님을 항상 알려 오해를 막는다
export function DemoBar() {
  if (!DEMO) return null;
  return <div className="demo-bar" role="note"><i />데모 화면 · 샘플 데이터이며 실제 영상은 만들지 않습니다</div>;
}
