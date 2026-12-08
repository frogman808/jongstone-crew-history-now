import { useEffect } from 'react';

export interface MenuItem { label: string; hint?: string; onClick: () => void; danger?: boolean; disabled?: boolean }

// 타임라인 블록 우클릭 메뉴 — 바깥을 누르거나 Esc를 누르면 닫힌다
export function ContextMenu({ x, y, items, onClose }: { x: number; y: number; items: MenuItem[]; onClose: () => void }) {
  useEffect(() => {
    const close = () => onClose();
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    addEventListener('pointerdown', close); addEventListener('keydown', key); addEventListener('blur', close);
    return () => { removeEventListener('pointerdown', close); removeEventListener('keydown', key); removeEventListener('blur', close); };
  }, [onClose]);
  const left = Math.min(x, innerWidth - 220), top = Math.min(y, innerHeight - items.length * 36 - 16);
  return (
    <div className="ctx-menu" style={{ left, top }} onPointerDown={e => e.stopPropagation()} onContextMenu={e => e.preventDefault()}>
      {items.map(it => (
        <button key={it.label} className={it.danger ? 'danger' : ''} disabled={it.disabled} onClick={() => { it.onClick(); onClose(); }}>
          <span>{it.label}</span>{it.hint && <kbd>{it.hint}</kbd>}
        </button>
      ))}
    </div>
  );
}
