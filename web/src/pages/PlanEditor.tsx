import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import type { Asset, Meta, Need, ProjectView, Scene } from '../types';
import { notifyError } from '../components/Toast';
import { NeedCard } from './AssetRequests';

// 마법사 4단계 — AI가 나눈 씬을 씬별로 고치고, 필요한 이미지를 채운다
export function PlanEditor({ view, meta, setView, onReplan }: { view: ProjectView; meta: Meta; setView: (v: ProjectView) => void; onReplan: () => void }) {
  const { scenes, assets, project: p } = view;
  const roleName = (r: string) => meta.roles.find(x => x.id === r)?.name || r;
  const nMotion = scenes.filter(s => s.mode !== 'character' && (s as any).render !== 'video').length;
  const allNeeds = scenes.flatMap(s => s.needs || []);
  const openReq = allNeeds.filter(n => n.required && n.asset_id == null && !n.skipped).length;
  const openAll = allNeeds.filter(n => n.asset_id == null && !n.skipped).length;

  return (
    <div className="pe">
      <div className="pe-sum">
        <div><b>{scenes.length}</b><span>씬</span></div>
        <div><b>{scenes.filter(s => (s as any).render === 'video' || s.mode === 'character').length}</b><span>시댄스 영상</span></div>
        <div><b>{p.mg_style ? nMotion : scenes.length}</b><span>{p.mg_style ? '모션그래픽' : '씬'}</span></div>
        <div className={openReq ? 'warn' : ''}><b>{openAll}</b><span>비어 있는 이미지 칸{openReq ? ` (필수 ${openReq})` : ''}</span></div>
        <button type="button" className="btn btn-sm" onClick={onReplan}>AI 기획 다시 받기</button>
      </div>
      {p.synopsis && <p className="pe-syn"><b>{p.title}</b> — {p.synopsis}</p>}
      {scenes.map(s => <SceneCard key={s.id} s={s} view={view} meta={meta} setView={setView} roleName={roleName} assets={assets} />)}
    </div>
  );
}

function SceneCard({ s, view, meta, setView, roleName, assets }: { s: Scene; view: ProjectView; meta: Meta; setView: (v: ProjectView) => void; roleName: (r: string) => string; assets: Asset[] }) {
  const render: 'video' | 'motion' = ((s as any).render as any) || (s.mode === 'character' ? 'video' : 'motion');
  const [title, setTitle] = useState(s.title), [text, setText] = useState(s.text), [visual, setVisual] = useState(s.visual || '');
  const [busy, setBusy] = useState('');
  const pick = useRef<HTMLInputElement>(null);
  const styleSlugs = (view.project.mg_styles ? view.project.mg_styles.split(',') : view.project.mg_style ? [view.project.mg_style] : []).filter(Boolean);
  useEffect(() => { setTitle(s.title); setText(s.text); setVisual(s.visual || ''); }, [s.title, s.text, s.visual]);

  const put = async (body: Record<string, any>) => { try { setView(await api<ProjectView>('PUT', `/api/scenes/${s.id}`, body)); } catch (e) { notifyError(e); } };
  const needAssetIds = new Set((s.needs || []).map(n => n.asset_id).filter((x): x is number => x != null));
  const extra = s.asset_ids.map(id => assets.find(a => a.id === id)).filter((a): a is Asset => !!a && !needAssetIds.has(a.id));

  const upNeed = async (n: Need, file: File | undefined) => {
    if (!file) return;
    if (!file.type.startsWith('image/')) return notifyError(new Error('이미지 파일만 올릴 수 있어요'));
    setBusy(n.id);
    try { const fd = new FormData(); fd.append('files', file); setView(await api<ProjectView>('POST', `/api/scenes/${s.id}/needs/${n.id}/upload`, fd)); } catch (e) { notifyError(e); } finally { setBusy(''); }
  };
  const skip = async (n: Need, v: boolean) => { try { setView(await api<ProjectView>('POST', `/api/scenes/${s.id}/needs/${n.id}/skip`, { skip: v })); } catch (e) { notifyError(e); } };
  const addFree = async (files: FileList | null) => {
    if (!files?.length) return;
    setBusy('free');
    try {
      const fd = new FormData(); for (const f of [...files]) { fd.append('files', f); fd.append('roles', 'other'); fd.append('notes', ''); }
      const r: any = await api('POST', `/api/projects/${view.project.id}/upload`, fd);
      setView(await api<ProjectView>('PUT', `/api/scenes/${s.id}`, { asset_ids: [...new Set([...s.asset_ids, ...(r.upload?.ids || [])])] }));
    } catch (e) { notifyError(e); } finally { setBusy(''); }
  };
  const setRole = async (a: Asset, role: string) => { try { setView(await api<ProjectView>('PUT', `/api/assets/${a.id}`, { role })); } catch (e) { notifyError(e); } };

  return (
    <section className={`pe-scene ${render}`}>
      <header className="pe-head">
        <span className="pe-no">{String(s.ord).padStart(2, '0')}</span>
        <input className="pe-title" value={title} onChange={e => setTitle(e.target.value)} onBlur={() => title.trim() && title !== s.title && put({ title })} />
        {render === 'motion' && styleSlugs.length > 1 && (
          <select className="pe-mg" value={s.mg_style && styleSlugs.includes(s.mg_style) ? s.mg_style : styleSlugs[0]} onChange={e => put({ mg_style: e.target.value })} title="이 씬의 모션그래픽 스타일">
            {styleSlugs.map(sl => <option key={sl} value={sl}>{meta.mgStyles?.find(m => m.slug === sl)?.name || sl}</option>)}
          </select>
        )}
        <div className="seg pe-seg">
          <button type="button" className={render === 'motion' ? 'on' : ''} onClick={() => render !== 'motion' && put({ render: 'motion', mode: 'narration' })} disabled={!view.project.mg_style} title={view.project.mg_style ? '' : '1단계에서 모션그래픽 스타일을 고르면 쓸 수 있어요'}>모션그래픽</button>
          <button type="button" className={render === 'video' ? 'on' : ''} onClick={() => render !== 'video' && put({ render: 'video' })}>시댄스 영상</button>
        </div>
      </header>

      <div className="pe-cols">
        <div className="pe-col">
          <div className="pe-who">
            <div className="seg">
              <button type="button" className={s.mode === 'narration' ? 'on' : ''} onClick={() => s.mode !== 'narration' && put({ mode: 'narration' })}>내레이션</button>
              <button type="button" className={s.mode === 'character' ? 'on' : ''} onClick={() => s.mode !== 'character' && put({ mode: 'character', render: 'video' })}>인물이 직접 말함</button>
            </div>
            {s.mode === 'character' && !!meta.charVoices?.length && (
              <select value={(s as any).voice && (s as any).voice !== 'none' ? (s as any).voice : ''} onChange={e => put({ voice: e.target.value || 'mid_m' })}>
                {!(s as any).voice || (s as any).voice === 'none' ? <option value="">목소리 선택</option> : null}
                {meta.charVoices.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}
              </select>
            )}
          </div>
          <label>{s.mode === 'character' ? '대사 (인물이 말하는 그대로)' : '내레이션'}
            <textarea rows={4} value={text} onChange={e => setText(e.target.value)} onBlur={() => text.trim() && text !== s.text && put({ text })} />
          </label>
          <label>장면 묘사 <span className="muted small">— 영상 프롬프트의 재료예요</span>
            <textarea rows={4} value={visual} onChange={e => setVisual(e.target.value)} onBlur={() => visual !== (s.visual || '') && put({ visual })} />
          </label>
          {!!s.directions?.length && <div className="muted small">참고한 연출 노트: {s.directions.map(d => d.name + (d.source === 'higgsfield' ? ' (Higgsfield 참고)' : '')).join(', ')}</div>}
        </div>

        <div className="pe-col pe-imgs">
          <div className="pe-imgs-head"><b>이 씬의 이미지</b>
            <button type="button" className="btn btn-xs" disabled={busy === 'free'} onClick={() => pick.current?.click()}>{busy === 'free' ? '올리는 중…' : '＋ 이미지 추가'}</button>
            <input ref={pick} type="file" multiple accept="image/*" hidden onChange={e => { addFree(e.target.files); e.target.value = ''; }} /></div>
          {!!(s.needs || []).length && (
            <div className="pe-needs">
              {(s.needs || []).map(n => <NeedCard key={n.id} n={n} roleName={roleName(n.role)} busy={busy === n.id}
                asset={n.asset_id != null ? assets.find(a => a.id === n.asset_id) : undefined} onFile={f => upNeed(n, f)} onSkip={v => skip(n, v)} />)}
            </div>
          )}
          {!!extra.length && (
            <div className="pe-extra">
              {extra.map(a => (
                <div key={a.id} className="pe-asset">
                  {a.mime.startsWith('video/') ? <video src={a.url} muted /> : <img src={a.url} alt={a.filename} />}
                  <select value={a.role} onChange={e => setRole(a, e.target.value)}>{meta.roles.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}</select>
                  <button type="button" className="btn btn-ghost btn-xs" title="이 씬에서 빼기" onClick={() => put({ asset_ids: s.asset_ids.filter(i => i !== a.id) })}>✕</button>
                </div>
              ))}
            </div>
          )}
          {!(s.needs || []).length && !extra.length && <div className="pe-none muted small">AI가 이 씬에 따로 요청한 이미지가 없어요. 쓰고 싶은 이미지가 있으면 추가하세요.</div>}
        </div>
      </div>
    </section>
  );
}
