import { useEffect, useState } from 'react';
import { api } from '../api';
import type { Meta, ProjectView } from '../types';
import { notifyError } from '../components/Toast';

const STYLE_KO: Record<string, string> = { casual: '캐주얼', real: '실사', anime: '애니메이션' };
const AUD_KO: Record<string, string> = { elementary: '초등', middle: '중·고등', general: '일반' };

export function PlanView({ view, meta, setView }: { view: ProjectView; meta: Meta; reload: () => void; setView: (v: ProjectView) => void }) {
  const { project: p, scenes, assets, clips } = view;
  const [md, setMd] = useState(p.script_md || '');
  const [dirty, setDirty] = useState(false);
  useEffect(() => { if (!dirty) setMd(p.script_md || ''); }, [p.script_md]);   // eslint-disable-line
  const applyScript = async () => {
    try { setView(await api('PUT', `/api/projects/${p.id}/script`, { md })); setDirty(false); } catch (e) { notifyError(e); }
  };
  const updAsset = async (id: number, f: any) => { try { setView(await api('PUT', `/api/assets/${id}`, f)); } catch (e) { notifyError(e); } };
  const facts = scenes.flatMap(s => s.facts);
  const verified = facts.filter(f => f.verified).length;

  return (
    <div className="page wide plan">
      <div className="plan-grid">
        <div className="card">
          <h2>{p.title || p.topic}</h2>
          <div className="muted small">{STYLE_KO[p.style]} · {p.target_sec}초 · {p.aspect} · {AUD_KO[p.audience]} · {p.perspective === 'character' ? '인물 1인칭' : '내레이터'}</div>
          <h3>시놉시스</h3>
          <p>{p.synopsis || <span className="muted">기획서가 아직 없습니다</span>}</p>
          {facts.length > 0 && (
            <div className={`fact-meter ${verified < facts.length ? 'warn' : ''}`}>
              사료 근거 대조 <b>{verified}/{facts.length}</b> — 씬마다 AI가 인용한 근거 문장을 사료 원문과 글자 단위로 대조했습니다. ⚠ 표시는 원문에서 찾지 못한 인용입니다.
            </div>
          )}
        </div>
        <div className="card">
          <h3>레퍼런스 사진 <span className="muted small">역할 태그가 @Image 번호 순서(인물→복식→유물→배경→기타)를 정합니다</span></h3>
          {!assets.length ? <div className="muted">레퍼런스 없음 — 텍스트만으로 생성합니다</div> : (
            <div className="asset-grid small">
              {assets.map(a => (
                <div key={a.id} className="asset-card">
                  {a.mime.startsWith('video/') ? <video src={a.url} muted /> : <img src={a.url} alt="" />}
                  <select value={a.role} onChange={e => updAsset(a.id, { role: e.target.value })}>{meta.roles.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}</select>
                  <input defaultValue={a.note} placeholder="설명" onBlur={e => e.target.value !== a.note && updAsset(a.id, { note: e.target.value })} />
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="card">
        <h3>씬 구성표</h3>
        <table className="scene-table">
          <thead><tr><th>#</th><th>제목</th><th>화자 · 방식</th><th>장면 묘사</th><th>자료</th><th>근거 사료</th><th>클립</th></tr></thead>
          <tbody>
            {scenes.map(s => (
              <tr key={s.id}>
                <td className="mono">{String(s.ord).padStart(2, '0')}</td>
                <td><b>{s.title}</b><div className="muted small">{s.summary}</div></td>
                <td className="nowrap">{s.speaker}<div className="muted small">{s.mode === 'character' ? '인물 대사(립싱크)' : '내레이션'}</div></td>
                <td className="small">{s.visual}{!!s.directions?.length && <div className="muted small">참고한 연출 노트: {s.directions.map(d => d.name + (d.source === 'higgsfield' ? ' (Higgsfield 참고)' : '')).join(', ')}</div>}</td>
                <td><div className="thumbs">{s.asset_ids.map(id => assets.find(a => a.id === id)).filter(Boolean).map(a => <img key={a!.id} src={a!.url} title={a!.note} alt="" />)}</div></td>
                <td className="small">{s.facts.map((f, i) => <div key={i} className={f.verified ? 'fact-ok' : 'fact-warn'}>{f.verified ? '✓' : '⚠'} {f.quote}</div>)}</td>
                <td className="mono">{clips.filter(c => c.scene_id === s.id).length}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="card">
        <div className="row-between">
          <h3>씬 대본 <span className="muted small">"# 씬 NN. 제목" 헤더 단위로 씬이 나뉘고, 씬 본문은 15초 클립으로 자동 분할됩니다</span></h3>
          <div className="row gap">
            {dirty && <button className="btn btn-ghost btn-sm" onClick={() => { setMd(p.script_md || ''); setDirty(false); }}>되돌리기</button>}
            <button className="btn btn-primary btn-sm" disabled={!dirty || p.running} onClick={applyScript}>대본 적용</button>
          </div>
        </div>
        <textarea className="script-editor mono" value={md} rows={18} onChange={e => { setMd(e.target.value); setDirty(true); }} disabled={p.running} />
        {dirty && <div className="muted small">적용하면 문장이 바뀐 클립만 다시 생성 대상이 됩니다 (같은 문장의 음성·영상은 유지). 적용 후 진행 상황 탭에서 "재개"를 누르세요.</div>}
        <details><summary className="muted small">사료 원문 보기</summary><pre className="source-view">{p.source_text}</pre></details>
      </div>
    </div>
  );
}
