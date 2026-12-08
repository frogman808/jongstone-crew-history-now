import { useMemo, useState } from 'react';
import type { MgStyle } from '../types';

// 모션그래픽 스타일 고르기 — Lemo-Opuscar 66종 (HyperFrames 로 렌더). 여러 개를 고르면 AI가 씬마다 어울리는 것을 배정한다.
// 선택하지 않으면 시댄스(20% 이내) 밖의 장면은 사진 모션.
const MAX_PICK = 8;
export function StylePicker({ styles, values, onChange }: { styles: MgStyle[]; values: string[]; onChange: (slugs: string[]) => void }) {
  const [cat, setCat] = useState('추천');
  const [q, setQ] = useState('');
  const cats = useMemo(() => ['추천', '전체', ...Array.from(new Set(styles.map(s => s.category)))], [styles]);
  const list = useMemo(() => {
    const t = q.trim().toLowerCase();
    return styles.filter(s => (t ? `${s.name} ${s.en} ${s.desc}`.toLowerCase().includes(t) : cat === '전체' || (cat === '추천' ? s.recommended : s.category === cat)));
  }, [styles, cat, q]);
  const picked = values.map(v => styles.find(s => s.slug === v)).filter((s): s is MgStyle => !!s);
  const toggle = (slug: string) => onChange(values.includes(slug) ? values.filter(v => v !== slug) : values.length >= MAX_PICK ? values : [...values, slug]);

  return (
    <div className="mg-picker">
      <div className="mg-toolbar">
        <button className={`mg-none ${!values.length ? 'on' : ''}`} onClick={() => onChange([])}>
          <b>사용 안 함</b><span className="muted small">시댄스 20% 이내 + 나머지는 사진 모션</span>
        </button>
        <input className="mg-search" value={q} onChange={e => setQ(e.target.value)} placeholder="스타일 검색 (예: 뉴스릴, 칠판, 목판)" />
      </div>
      <div className="mg-cats">
        {cats.map(c => <button key={c} className={`tag ${!q && cat === c ? 'on' : ''}`} onClick={() => { setCat(c); setQ(''); }}>{c}{c === '추천' ? ' ★' : ''}</button>)}
      </div>
      <div className="mg-grid">
        {list.map(s => (
          <button key={s.slug} className={`mg-card ${values.includes(s.slug) ? 'on' : ''}`} onClick={() => toggle(s.slug)} title={s.en}>
            <span className="mg-thumb"><img src={s.thumb} alt="" loading="lazy" />{values.includes(s.slug) && <i className="mg-num">{values.indexOf(s.slug) + 1}</i>}{s.recommended && <i className="mg-star">추천</i>}</span>
            <b>{s.name}</b>
            <span className="muted small">{s.desc}</span>
          </button>
        ))}
        {!list.length && <div className="muted">맞는 스타일이 없습니다.</div>}
      </div>
      {!!picked.length && (
        <div className="mg-picked">
          <div className="mg-chips">{picked.map(s => <button key={s.slug} type="button" className="tag on" onClick={() => toggle(s.slug)} title="눌러서 빼기">{s.name} ✕</button>)}</div>
          {picked.length === 1
            ? <span>선택: <b>{picked[0].name}</b> <span className="muted">({picked[0].en})</span> — 인물이 직접 말하는 장면을 뺀 모든 장면을 이 스타일의 모션그래픽으로 만듭니다 (Runway 크레딧 0, 사료 사진은 원본 그대로).</span>
            : <span><b>{picked.length}개</b> 선택 — AI가 기획할 때 씬마다 내용에 가장 어울리는 스타일을 배정해요. 4단계(씬 · 이미지)에서 씬별로 바꿀 수도 있어요. (최대 {MAX_PICK}개, 인물이 직접 말하는 장면은 제외)</span>}
        </div>
      )}
    </div>
  );
}
