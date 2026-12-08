// 씬(카테고리)별 클립 목록 — 다듬기(합치기 / 삭제 / 재분할), 타임라인으로 끌어다 놓기
import { useState } from 'react';
import { api } from '../api';
import type { Clip, ProjectView, Scene } from '../types';
import { notify, notifyError } from '../components/Toast';

interface Props {
  view: ProjectView; inTimeline: Map<number, number>; selectedClipId: number | null;
  onPick: (clipId: number) => void; onAdd: (clipId: number) => void; setView: (v: ProjectView) => void;
}

export function Library({ view, inTimeline, selectedClipId, onPick, onAdd, setView }: Props) {
  const [checked, setChecked] = useState<Set<number>>(new Set());
  const toggle = (id: number) => setChecked(s => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const running = view.project.running;
  const sceneAct = async (s: Scene, act: 'merge' | 'delete' | 'resplit') => {
    const ids = view.clips.filter(c => c.scene_id === s.id && checked.has(c.id)).map(c => c.id);
    if (act === 'merge' && ids.length < 2) return notify('같은 씬에서 합칠 클립을 2개 이상 체크하세요', 'error');
    if (act === 'delete' && !ids.length) return notify('지울 클립을 체크하세요', 'error');
    const msg = { merge: `${ids.length}개 클립을 하나로 합칠까요? 합친 클립은 음성·영상을 다시 만들어야 합니다.`, delete: `${ids.length}개 클립을 지울까요?`, resplit: '이 씬을 대본에서 다시 15초 단위로 나눌까요? 문장이 같은 클립은 유지됩니다.' }[act];
    if (!confirm(msg)) return;
    try { setView(await api('POST', `/api/scenes/${s.id}/${act}`, { ids })); setChecked(new Set()); } catch (e) { notifyError(e); }
  };

  return (
    <div className="library">
      <div className="panel-title">클립 라이브러리 <span className="muted small">끌어서 타임라인에 추가</span></div>
      <div className="library-scroll">
        {view.scenes.map(s => {
          const clips = view.clips.filter(c => c.scene_id === s.id);
          const anyChecked = clips.some(c => checked.has(c.id));
          return (
            <div key={s.id} className="lib-scene">
              <div className="lib-scene-head">
                <b>{String(s.ord).padStart(2, '0')}. {s.title}</b>
                <span className="muted small">{s.mode === 'character' ? `🗣 ${s.speaker}` : '내레이션'}</span>
              </div>
              <div className="lib-scene-actions">
                <button className="btn btn-xs" disabled={running || !anyChecked} onClick={() => sceneAct(s, 'merge')}>합치기</button>
                <button className="btn btn-xs" disabled={running || !anyChecked} onClick={() => sceneAct(s, 'delete')}>삭제</button>
                <button className="btn btn-xs" disabled={running} onClick={() => sceneAct(s, 'resplit')}>재분할</button>
              </div>
              {clips.map(c => <ClipCard key={c.id} c={c} n={inTimeline.get(c.id) || 0} sel={selectedClipId === c.id} checked={checked.has(c.id)}
                onCheck={() => toggle(c.id)} onPick={() => onPick(c.id)} onAdd={() => onAdd(c.id)} ord={s.ord} />)}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function ClipCard({ c, n, sel, checked, onCheck, onPick, onAdd, ord }: { c: Clip; n: number; sel: boolean; checked: boolean; onCheck: () => void; onPick: () => void; onAdd: () => void; ord: number }) {
  const failed = [c.tts_status, c.prompt_status, c.video_status].includes('failed');
  return (
    <div className={`lib-clip ${sel ? 'sel' : ''} ${failed ? 'failed' : ''}`} draggable={!!c.video_url}
      onDragStart={e => { e.dataTransfer.setData('text/clip-id', String(c.id)); e.dataTransfer.effectAllowed = 'copy'; }} onClick={onPick}>
      <input type="checkbox" checked={checked} onChange={onCheck} onClick={e => e.stopPropagation()} />
      <div className="lib-thumb">
        {c.video_url ? <video src={c.video_url + '#t=0.5'} muted preload="metadata" /> : <span className="muted small">{c.busy || c.video_status === 'running' ? '생성 중' : failed ? '실패' : '대기'}</span>}
        {c.busy && <i className="spin overlay-spin" />}
      </div>
      <div className="lib-meta">
        <div className="row-between"><span className="mono small">{String(ord).padStart(2, '0')}-{String(c.seq).padStart(2, '0')}</span>
          <span className="muted small">{c.duration_ms ? `${(c.duration_ms / 1000).toFixed(1)}s` : ''}{n ? ` · ✓${n > 1 ? n : ''}` : ''}</span></div>
        <div className="lib-text">{c.text}</div>
      </div>
      {c.video_url && <button className="btn btn-xs add-btn" title="타임라인 끝에 추가" onClick={e => { e.stopPropagation(); onAdd(); }}>＋</button>}
    </div>
  );
}
