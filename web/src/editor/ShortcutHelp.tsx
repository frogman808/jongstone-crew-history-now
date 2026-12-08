export const SHORTCUTS: [string, string][] = [
  ['Space', '재생 / 정지'], ['← →', '0.1초 이동 (Shift: 1초)'], ['Home / End', '처음 / 끝으로'],
  ['S', '재생 위치에서 클립 나누기'], ['⌘D', '선택한 클립 복제'], ['Delete', '선택한 클립 빼기'],
  ['[  ]', '재생 위치까지 시작 / 끝 트림'], ['⌘Z / ⇧⌘Z', '실행 취소 / 다시 실행'],
  ['+  −', '타임라인 확대 / 축소'], ['⌘ + 휠', '커서 위치 기준 확대'], ['Alt + 드래그', '트림 스냅 끄기'], ['?', '이 도움말'],
];

export function ShortcutHelp({ onClose }: { onClose: () => void }) {
  return (
    <div className="modal-back" onClick={onClose}>
      <div className="modal card" onClick={e => e.stopPropagation()} role="dialog" aria-label="단축키">
        <div className="row-between"><h3>단축키</h3><button className="btn btn-sm btn-ghost" onClick={onClose}>닫기</button></div>
        <div className="shortcut-grid">{SHORTCUTS.map(([k, d]) => <div key={k}><kbd>{k}</kbd><span>{d}</span></div>)}</div>
        <p className="muted small">블록을 끌면 순서가 바뀌고, 양끝 손잡이로 트림하며, ◆ 버튼으로 컷/페이드를 바꿉니다. 블록을 우클릭하면 메뉴가 열립니다.</p>
      </div>
    </div>
  );
}
