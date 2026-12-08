// 모션그래픽 코드 편집 창 — HTML+GSAP 를 고치면 검사 → 렌더해 새 테이크로 만든다 (실패하면 기존 영상 유지)
import { useState } from 'react';
import { applyTexts, extractTexts } from '@shared/motionText';
import { api } from '../api';
import type { Clip, ProjectView } from '../types';

export function MotionCode({ clip, busy, setView }: { clip: Clip; busy: boolean; setView: (v: ProjectView) => void }) {
  const saved = clip.prompt_text || '';
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState(saved);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);
  const [rendering, setRendering] = useState(false);
  // 글자 탭: 들어올 때의 코드(base)에서 칸을 뽑고, 고친 값만 끼워 넣는다 — 칸을 비워도 목록이 흔들리지 않는다
  const [tab, setTab] = useState<'text' | 'code'>('text');
  const [base, setBase] = useState(saved);
  const [values, setValues] = useState<Record<number, string>>({});
  const fields = open && tab === 'text' ? extractTexts(base) : [];
  const load = (html: string) => { setCode(html); setBase(html); setValues({}); };
  const editText = (i: number, v: string) => { const next = { ...values, [i]: v }; setValues(next); setCode(applyTexts(base, fields, next)); setDone(false); };
  const showTab = (t: 'text' | 'code') => { if (t === 'text') { setBase(code); setValues({}); } setTab(t); };
  const show = () => { load(saved); setTab('text'); setError(''); setDone(false); setOpen(true); };
  const close = () => { if (rendering) return; if (code !== saved && !confirm('고친 코드를 버리고 닫을까요?')) return; setOpen(false); };
  const render = async () => {
    setRendering(true); setError(''); setDone(false);
    try {
      const v: ProjectView = await api('POST', `/api/clips/${clip.id}/motion-code`, { html: code });
      setView(v); load(v.clips.find(c => c.id === clip.id)?.prompt_text || code); setDone(true);
    } catch (e: any) { setError(e.message); }
    finally { setRendering(false); }
  };
  return (
    <section>
      <h4>모션그래픽 코드</h4>
      {clip.prompt_summary && <p className="small">{clip.prompt_summary}</p>}
      <button className="btn btn-sm" onClick={show}>글자·코드 수정</button>
      {open && (
        <div className="modal-back" onKeyDown={e => { e.stopPropagation(); if (e.key === 'Escape') close(); }}>
          <div className="modal card mg-code">
            <div className="row gap"><h3>모션그래픽 코드 (HTML + GSAP)</h3></div>
            <div className="row gap">
              <button className={`btn btn-sm ${tab === 'text' ? 'btn-primary' : 'btn-ghost'}`} onClick={() => showTab('text')}>글자만 수정</button>
              <button className={`btn btn-sm ${tab === 'code' ? 'btn-primary' : 'btn-ghost'}`} onClick={() => showTab('code')}>전체 코드</button>
            </div>
            <p className="muted small">{tab === 'text' ? '화면에 나오는 글자만 모았습니다. 글자가 많이 길어지면 상자를 넘쳐 검사에 걸릴 수 있습니다.' : '글자·색·위치·타이밍을 직접 고칠 수 있습니다.'} 검사를 통과하면 새 테이크로 렌더하며, 실패하면 지금 영상은 그대로 둡니다.</p>
            {tab === 'text' ? (
              <div className="mg-texts">
                {fields.map((f, i) => (
                  <label key={i}>
                    <span className="mono muted small">{f.label}</span>
                    <input value={values[i] ?? f.value} disabled={rendering} onChange={e => editText(i, e.target.value)} />
                  </label>
                ))}
                {!fields.length && <div className="muted small">고칠 수 있는 글자를 찾지 못했습니다. ‘전체 코드’에서 고쳐 주세요.</div>}
              </div>
            ) : (
              <textarea className="mono prompt-box" spellCheck={false} autoFocus value={code} disabled={rendering} onChange={e => { setCode(e.target.value); setDone(false); }} />
            )}
            {error && <pre className="note-err small mg-error">{error}</pre>}
            {done && <div className="ok-text small">새 테이크를 만들어 타임라인에 반영했습니다. 완성 mp4에는 ‘내보내기’를 다시 해야 들어갑니다.</div>}
            <div className="row gap wrap">
              <button className="btn btn-sm btn-primary" disabled={busy || rendering || code === saved} onClick={render}>{rendering ? <><i className="spin" /> 검사·렌더 중…</> : '검사하고 다시 렌더'}</button>
              <button className="btn btn-sm btn-ghost" disabled={rendering || code === saved} onClick={() => { load(saved); setError(''); }}>되돌리기</button>
              <button className="btn btn-sm btn-ghost" disabled={rendering} onClick={close}>닫기</button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
