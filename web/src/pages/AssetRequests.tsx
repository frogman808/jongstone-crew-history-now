import { useRef, useState } from 'react';
import { api } from '../api';
import type { Meta, ProjectView, Need } from '../types';
import { notify, notifyError } from '../components/Toast';

// 기획이 끝난 뒤 "이 장면엔 이런 이미지가 필요해요" — 칸마다 올리거나 건너뛰고, 다 정리되면 이어서 생성한다
export function AssetRequests({ view, meta, setView }: { view: ProjectView; meta: Meta | null; setView: (v: ProjectView) => void }) {
  const { scenes, assets, project: p } = view;
  const [busy, setBusy] = useState<string>('');
  const roleName = (r: string) => meta?.roles.find(x => x.id === r)?.name || r;
  const withNeeds = scenes.filter(s => (s.needs || []).length);
  const all = withNeeds.flatMap(s => (s.needs || []).map(n => ({ s, n })));
  const open = all.filter(({ n }) => n.asset_id == null && !n.skipped);
  const missingRequired = open.filter(({ n }) => n.required);

  const upload = async (sid: number, n: Need, file: File | undefined) => {
    if (!file) return;
    if (!file.type.startsWith('image/')) return notify('이미지 파일만 올릴 수 있어요', 'error');
    setBusy(`${sid}:${n.id}`);
    try { const fd = new FormData(); fd.append('files', file); setView(await api<ProjectView>('POST', `/api/scenes/${sid}/needs/${n.id}/upload`, fd)); }
    catch (e) { notifyError(e); } finally { setBusy(''); }
  };
  const skip = async (sid: number, n: Need, v: boolean) => { try { setView(await api<ProjectView>('POST', `/api/scenes/${sid}/needs/${n.id}/skip`, { skip: v })); } catch (e) { notifyError(e); } };
  const go = async () => {
    if (missingRequired.length && !confirm(`필수 이미지 ${missingRequired.length}개가 비어 있어요.\n비어 있는 칸은 이미지 없이 만들어서, 인물 얼굴이나 책 글자가 원하는 모습과 다르게 나올 수 있어요. 그래도 계속할까요?`)) return;
    setBusy('go');
    try { setView(await api<ProjectView>('POST', `/api/projects/${p.id}/assets/confirm`)); notify('이어서 생성합니다', 'success'); }
    catch (e) { notifyError(e); } finally { setBusy(''); }
  };

  return (
    <section className="ar">
      <div className="ar-head">
        <div>
          <span className="pv-label">기획 완료 · 이미지 요청</span>
          <h2>이 장면들에 필요한 이미지를 알려 드려요</h2>
          <p className="muted">올리면 해당 장면에만 쓰이고, 건너뛰면 그 칸은 이미지 없이 만들어요. 필수 표시가 붙은 칸은 인물 얼굴·책 글자처럼 결과 차이가 큰 이미지예요.</p>
        </div>
        <div className="ar-count"><b>{all.length - open.length}</b><small>/ {all.length}</small><span>채움·건너뜀</span></div>
      </div>

      {!withNeeds.length && <div className="ar-empty">AI가 따로 요청한 이미지가 없어요. 바로 이어서 만들 수 있어요.</div>}
      {withNeeds.map(s => (
        <div key={s.id} className="ar-scene">
          <div className="ar-scene-head">
            <span className="ar-no">{String(s.ord).padStart(2, '0')}</span>
            <b>{s.title}</b>
            <span className={`pv-kind ${s.mode === 'character' ? 'video' : ''}`}>{s.mode === 'character' ? '인물 대사' : '내레이션'}</span>
            <span className="ar-text" title={s.text}>{s.text}</span>
          </div>
          <div className="ar-needs">
            {(s.needs || []).map(n => <NeedCard key={n.id} n={n} roleName={roleName(n.role)} busy={busy === `${s.id}:${n.id}`}
              asset={n.asset_id != null ? assets.find(a => a.id === n.asset_id) : undefined}
              onFile={f => upload(s.id, n, f)} onSkip={v => skip(s.id, n, v)} />)}
          </div>
        </div>
      ))}

      <div className="ar-foot">
        <span className="muted small">{open.length ? `아직 ${open.length}칸이 비어 있어요${missingRequired.length ? ` (필수 ${missingRequired.length})` : ''}` : '모든 칸을 정리했어요'}</span>
        <button className="btn btn-primary btn-lg" disabled={busy === 'go'} onClick={go}>{busy === 'go' ? '시작하는 중…' : open.length ? '비운 채로 계속하기 →' : '이미지 확인하고 계속하기 →'}</button>
      </div>
    </section>
  );
}

export function NeedCard({ n, roleName, asset, busy, onFile, onSkip }: { n: Need; roleName: string; asset?: { url: string; filename: string; mime: string }; busy: boolean; onFile: (f: File | undefined) => void; onSkip: (v: boolean) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [drag, setDrag] = useState(false);
  const state = asset ? 'filled' : n.skipped ? 'skipped' : 'open';
  return (
    <div className={`ar-need ${state} ${n.required ? 'req' : ''}`}>
      <div className="ar-need-top">
        <span className="ar-role">{roleName}</span>
        <span className={`ar-badge ${n.required ? 'req' : ''}`}>{n.required ? '필수' : '있으면 좋아요'}</span>
      </div>
      <b className="ar-label">{n.label}</b>
      {n.why && <span className="ar-why">{n.why}</span>}
      <div className={`ar-drop ${drag ? 'drag' : ''}`} onClick={() => state !== 'skipped' && input.current?.click()}
        onDragOver={e => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)} onDrop={e => { e.preventDefault(); setDrag(false); onFile(e.dataTransfer.files[0]); }}>
        {asset ? <img src={asset.url} alt={asset.filename} />
          : state === 'skipped' ? <span className="muted small">건너뜀 — 이미지 없이 만들어요</span>
          : busy ? <span className="muted small">올리는 중…</span>
          : <span className="muted small">이미지를 끌어다 놓거나 클릭</span>}
        <input ref={input} type="file" accept="image/*" hidden onChange={e => { onFile(e.target.files?.[0]); e.target.value = ''; }} />
      </div>
      <div className="ar-actions">
        {asset && <button type="button" className="btn btn-ghost btn-xs" onClick={() => input.current?.click()}>바꾸기</button>}
        {!asset && <button type="button" className="btn btn-ghost btn-xs" onClick={() => onSkip(!n.skipped)}>{n.skipped ? '다시 올리기' : '건너뛰기'}</button>}
      </div>
    </div>
  );
}
