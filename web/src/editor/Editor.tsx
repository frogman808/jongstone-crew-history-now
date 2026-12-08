// 영상 편집 최종 에디터 — 라이브러리 | Canvas 프리뷰 | 속성  /  멀티트랙 타임라인
//  편집 동작(나누기·복제·트림·삭제)은 모두 타임라인 한 곳(change)을 거쳐 실행 취소 기록과 자동 저장에 반영된다.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, fmtSec1 } from '../api';
import { duplicateItem, itemDur, layout, MIN_PIECE, newItem, nextTransition, splitItem, totalDur, TRANSITION_KO, type Timeline, type TimelineItem } from '@shared/timeline';
import type { Clip, Meta, ProjectView } from '../types';
import { notify, notifyError } from '../components/Toast';
import { Preview } from './Preview';
import { TimelineView } from './TimelineView';
import { Library } from './Library';
import { Inspector } from './Inspector';
import { ContextMenu, type MenuItem } from './ContextMenu';
import { ShortcutHelp } from './ShortcutHelp';

const SIZES = { '16:9': { w: 1280, h: 720 }, '9:16': { w: 720, h: 1280 } };
const PPS_MIN = 6, PPS_MAX = 200;
type SaveState = { kind: 'saved' | 'saving' | 'error'; at: number; error?: string };

// 영상 길이(초) — 트림 상한
function useVideoDurations(urls: string[]) {
  const [map, setMap] = useState<Record<string, number>>({});
  useEffect(() => {
    for (const u of urls) {
      if (map[u] !== undefined) continue;
      const v = document.createElement('video'); v.preload = 'metadata'; v.src = u;
      v.onloadedmetadata = () => setMap(m => ({ ...m, [u]: v.duration })); v.onerror = () => setMap(m => ({ ...m, [u]: 0 }));
    }
  }, [urls.join('|')]);   // eslint-disable-line
  return map;
}

export function Editor({ view, setView }: { view: ProjectView; meta: Meta; reload: () => void; setView: (v: ProjectView) => void }) {
  const p = view.project;
  const { w, h } = SIZES[p.aspect] || SIZES['16:9'];
  const [tl, setTl] = useState<Timeline | null>(view.timeline);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [pickedClip, setPickedClip] = useState<number | null>(null);
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [pps, setPps] = useState(40);
  const [save, setSave] = useState<SaveState>({ kind: 'saved', at: Date.now() });
  const [menu, setMenu] = useState<{ x: number; y: number; item: TimelineItem } | null>(null);
  const [help, setHelp] = useState(false);
  const history = useRef<{ past: Timeline[]; future: Timeline[] }>({ past: [], future: [] });
  const dirty = useRef(false);
  const tlRef = useRef(tl); tlRef.current = tl;
  const timeRef = useRef(time); timeRef.current = time;

  // 서버 타임라인이 바뀌면(재생성으로 클립 추가 등) 로컬 편집이 없을 때만 받아온다
  useEffect(() => { if (!dirty.current && view.timeline) setTl(view.timeline); }, [JSON.stringify(view.timeline)]);   // eslint-disable-line

  const clips = useMemo(() => new Map(view.clips.map(c => [c.id, c])), [view.clips]);
  const takeUrl = useMemo(() => new Map(view.clips.flatMap(c => c.takes.map(t => [t.id, t.url] as const))), [view.clips]);
  const videoUrlOf = useCallback((clipId: number, takeId: number | null) => (takeId && takeUrl.get(takeId)) || clips.get(clipId)?.video_url || null, [clips, takeUrl]);
  const durs = useVideoDurations(view.clips.map(c => c.video_url).filter(Boolean) as string[]);
  const videoSec = (it: TimelineItem) => { const u = videoUrlOf(it.clipId, it.takeId); return u ? durs[u] || undefined : undefined; };

  // 저장 (디바운스) — 실패하면 상태 표시줄에서 다시 시도할 수 있다
  const saveTimer = useRef<number>(0);
  const flush = async (next: Timeline) => {
    setSave({ kind: 'saving', at: Date.now() });
    try { await api('PUT', `/api/projects/${p.id}/timeline`, { timeline: next }); setSave({ kind: 'saved', at: Date.now() }); dirty.current = false; }
    catch (e: any) { setSave({ kind: 'error', at: Date.now(), error: e.message }); notifyError(e); }
  };
  const persist = (next: Timeline) => { setSave({ kind: 'saving', at: Date.now() }); clearTimeout(saveTimer.current); saveTimer.current = window.setTimeout(() => flush(next), 600); };
  useEffect(() => () => clearTimeout(saveTimer.current), []);

  const change = (next: Timeline, commit = true) => {
    const cur = tlRef.current;
    if (commit && cur) { history.current.past.push(cur); history.current.past = history.current.past.slice(-80); history.current.future = []; }
    dirty.current = true; setTl(next); if (commit) persist(next);
  };
  // 트림 드래그 중간 상태는 기록하지 않고, 손을 뗄 때 드래그 시작 전 상태를 한 번만 기록
  const dragStart = useRef<Timeline | null>(null);
  const onTimelineChange = (next: Timeline, commit: boolean) => {
    if (!commit) { if (!dragStart.current) dragStart.current = tl; dirty.current = true; setTl(next); return; }
    if (dragStart.current) { history.current.past.push(dragStart.current); history.current.future = []; dragStart.current = null; dirty.current = true; setTl(next); persist(next); return; }
    change(next, true);
  };
  const undo = () => { const prev = history.current.past.pop(); const cur = tlRef.current; if (!prev || !cur) return; history.current.future.push(cur); dirty.current = true; setTl(prev); persist(prev); };
  const redo = () => { const nxt = history.current.future.pop(); const cur = tlRef.current; if (!nxt || !cur) return; history.current.past.push(cur); dirty.current = true; setTl(nxt); persist(nxt); };

  const selected = tl?.items.find(i => i.id === selectedId) || null;
  const inspectorClip: Clip | null = selected ? clips.get(selected.clipId) || null : pickedClip ? clips.get(pickedClip) || null : null;
  const updItem = (patch: Partial<TimelineItem>) => tl && selected && change({ ...tl, items: tl.items.map(i => i.id === selected.id ? { ...i, ...patch } : i) });
  const removeItem = (id: string) => { const cur = tlRef.current; if (!cur) return; change({ ...cur, items: cur.items.filter(i => i.id !== id) }); setSelectedId(s => s === id ? null : s); };
  const addClip = (clipId: number, index?: number) => {
    const c = clips.get(clipId); if (!c || !tl) return;
    const it = newItem(c, c.video_url ? durs[c.video_url] : undefined);
    const items = [...tl.items]; items.splice(index ?? items.length, 0, it);
    change({ ...tl, items }); setSelectedId(it.id);
  };

  // ── 편집 동작 ──────────────────────────────────────────────
  const itemAt = (t: number) => { const cur = tlRef.current; if (!cur) return null; return layout(cur).find(e => t >= e.start && t < e.end) ?? null; };
  const splitAtPlayhead = (id?: string) => {
    const cur = tlRef.current; if (!cur) return;
    const e = id ? layout(cur).find(x => x.item.id === id) : itemAt(timeRef.current);
    if (!e) return notify('나눌 클립 위에 재생 위치를 놓으세요', 'error');
    const at = timeRef.current - e.start;
    const r = splitItem(cur, e.item.id, at);
    if (!r) return notify(`양쪽 조각이 ${MIN_PIECE}초 이상 되는 위치에서 나눌 수 있습니다`, 'error');
    change(r.tl); setSelectedId(r.newId); notify('재생 위치에서 나눴습니다 — 뒤쪽 조각은 내레이션을 이어서 재생합니다', 'success');
  };
  const duplicate = (id: string) => { const cur = tlRef.current; const r = cur && duplicateItem(cur, id); if (r) { change(r.tl); setSelectedId(r.newId); } };
  const trimToPlayhead = (side: 'in' | 'out') => {
    const cur = tlRef.current; const it = cur?.items.find(i => i.id === selectedId); if (!cur || !it) return notify('트림할 클립을 먼저 선택하세요', 'error');
    const e = layout(cur).find(x => x.item.id === it.id)!; const t = timeRef.current;
    if (t < e.start || t > e.end) return notify('재생 위치를 선택한 클립 안에 놓으세요', 'error');
    const src = +(it.in + (t - e.start)).toFixed(2);
    const next = side === 'in' ? { ...it, in: Math.min(src, it.out - MIN_PIECE) } : { ...it, out: Math.max(src, it.in + MIN_PIECE) };
    if (side === 'out' && videoSec(it) && next.out > videoSec(it)!) next.out = videoSec(it)!;
    change({ ...cur, items: cur.items.map(i => i.id === it.id ? next : i) });
  };
  const seek = (t: number) => { const cur = tlRef.current; setTime(Math.max(0, Math.min(t, cur ? totalDur(cur) : 0))); };
  const zoom = (next: number) => setPps(Math.max(PPS_MIN, Math.min(PPS_MAX, next)));
  const fitZoom = () => {
    const el = document.querySelector('.timeline') as HTMLElement | null; const cur = tlRef.current; if (!el || !cur) return;
    const t = totalDur(cur); if (t > 0) zoom((el.clientWidth - 72 - 80) / t);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input, textarea, select, [contenteditable]')) return;
      const mod = e.metaKey || e.ctrlKey, k = e.key;
      if (e.code === 'Space') { e.preventDefault(); setPlaying(x => !x); }
      else if ((k === 'Delete' || k === 'Backspace') && selectedId) { e.preventDefault(); removeItem(selectedId); }
      else if (mod && k.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); }
      else if (mod && k.toLowerCase() === 'd' && selectedId) { e.preventDefault(); duplicate(selectedId); }
      else if (!mod && k.toLowerCase() === 's') { e.preventDefault(); splitAtPlayhead(); }
      else if (k === 'ArrowLeft') { e.preventDefault(); setPlaying(false); seek(timeRef.current - (e.shiftKey ? 1 : 0.1)); }
      else if (k === 'ArrowRight') { e.preventDefault(); setPlaying(false); seek(timeRef.current + (e.shiftKey ? 1 : 0.1)); }
      else if (k === 'Home') { e.preventDefault(); seek(0); }
      else if (k === 'End') { e.preventDefault(); seek(tlRef.current ? totalDur(tlRef.current) : 0); }
      else if (k === '[') { e.preventDefault(); trimToPlayhead('in'); }
      else if (k === ']') { e.preventDefault(); trimToPlayhead('out'); }
      else if (k === '+' || k === '=') { e.preventDefault(); setPps(x => Math.min(PPS_MAX, x * 1.25)); }
      else if (k === '-' || k === '_') { e.preventDefault(); setPps(x => Math.max(PPS_MIN, x / 1.25)); }
      else if (k === '?') { e.preventDefault(); setHelp(x => !x); }
    };
    addEventListener('keydown', onKey); return () => removeEventListener('keydown', onKey);
  });   // eslint-disable-line

  const exportVideo = async () => {
    if (!tl) return;
    try { setView(await api('POST', `/api/projects/${p.id}/render`, { timeline: tl })); notify('내보내기를 시작했습니다', 'success'); } catch (e) { notifyError(e); }
  };

  if (!tl) {
    const ready = view.clips.some(c => c.video_url);
    return (
      <div className="page"><div className="card empty-editor">
        {p.running ? <p>영상을 만드는 중입니다. 클립이 준비되면 타임라인이 열립니다.</p> : ready
          ? <><p>타임라인이 아직 없습니다.</p><button className="btn btn-primary" onClick={async () => setView(await api('POST', `/api/projects/${p.id}/timeline/sync`))}>준비된 클립으로 타임라인 만들기</button></>
          : <p>아직 생성된 클립이 없습니다. 진행 상황 탭에서 생성을 시작하세요.</p>}
      </div></div>
    );
  }

  const total = totalDur(tl);
  const inTimeline = new Map<number, number>(); tl.items.forEach(i => inTimeline.set(i.clipId, (inTimeline.get(i.clipId) || 0) + 1));
  const r = view.render;
  const here = itemAt(time);
  const canSplit = !!here && time - here.start >= MIN_PIECE && here.end - time >= MIN_PIECE;
  const menuItems = (it: TimelineItem): MenuItem[] => {
    const e = layout(tl).find(x => x.item.id === it.id);
    const inside = !!e && time - e.start >= MIN_PIECE && e.end - time >= MIN_PIECE;
    return [
      { label: '재생 위치에서 나누기', hint: 'S', disabled: !inside, onClick: () => splitAtPlayhead(it.id) },
      { label: '복제', hint: '⌘D', onClick: () => duplicate(it.id) },
      { label: `앞 전환: ${TRANSITION_KO[it.transition]} → ${TRANSITION_KO[nextTransition(it.transition)]}`, onClick: () => change({ ...tl, items: tl.items.map(x => x.id === it.id ? { ...x, transition: nextTransition(x.transition) } : x) }) },
      { label: '타임라인에서 빼기', hint: 'Delete', danger: true, onClick: () => removeItem(it.id) },
    ];
  };
  const saveLabel = save.kind === 'saving' ? '저장 중…' : save.kind === 'error' ? '저장 실패' : `저장됨 ${new Date(save.at).toTimeString().slice(0, 5)}`;

  return (
    <div className="editor">
      <div className="editor-bar">
        <div className="row gap">
          <button className="btn btn-sm" onClick={undo} disabled={!history.current.past.length} title="실행 취소 (⌘Z)">↶</button>
          <button className="btn btn-sm" onClick={redo} disabled={!history.current.future.length} title="다시 실행 (⇧⌘Z)">↷</button>
          <span className="bar-sep" />
          <button className="btn btn-sm" onClick={() => splitAtPlayhead()} disabled={!canSplit} title="재생 위치에서 클립 나누기 (S)">✂ 나누기</button>
          <button className="btn btn-sm" onClick={() => selectedId && duplicate(selectedId)} disabled={!selected} title="복제 (⌘D)">복제</button>
          <button className="btn btn-sm" onClick={() => selectedId && removeItem(selectedId)} disabled={!selected} title="타임라인에서 빼기 (Delete)">삭제</button>
          <span className="bar-sep" />
          <span className={`save-state ${save.kind}`} title={save.error}>{save.kind === 'saving' && <i className="spin" />}{saveLabel}</span>
          {save.kind === 'error' && <button className="btn btn-xs" onClick={() => flush(tl)}>다시 저장</button>}
          {p.running && <span className="badge badge-blue"><i className="spin" />생성 진행 중 — 완료된 클립부터 편집 가능</span>}
        </div>
        <div className="row gap">
          {r?.status === 'running' && <span className="render-progress"><i style={{ width: `${r.progress}%` }} />내보내는 중 {r.progress}%</span>}
          {r?.status === 'failed' && <span className="warn-text small" title={r.error}>내보내기 실패</span>}
          {(r?.status === 'done' ? r.url : p.export_url) && <a className="btn btn-sm" href={(r?.status === 'done' ? r.url : p.export_url) + '?download=' + encodeURIComponent((p.title || 'history') + '.mp4')}>⬇ 최종 영상</a>}
          <button className="btn btn-sm btn-ghost" onClick={() => setHelp(true)} title="단축키 (?)">⌨ 단축키</button>
          <button className="btn btn-sm btn-primary" disabled={r?.status === 'running' || !tl.items.length} onClick={exportVideo}>내보내기 (FFmpeg)</button>
        </div>
      </div>

      <div className="editor-main">
        <Library view={view} inTimeline={inTimeline} selectedClipId={inspectorClip?.id ?? null} setView={setView}
          onPick={id => { setPickedClip(id); const it = tl.items.find(i => i.clipId === id); setSelectedId(it?.id ?? null); if (it) setTime(tl.items.slice(0, tl.items.indexOf(it)).reduce((a, x) => a + itemDur(x), 0) + 0.01); }}
          onAdd={id => addClip(id)} />
        <div className="preview-wrap">
          <div className={`preview-stage ${p.aspect === '9:16' ? 'portrait' : ''}`}>
            <Preview tl={tl} clips={clips} videoUrlOf={videoUrlOf} w={w} h={h} time={time} playing={playing} onTime={setTime} onEnd={() => setPlaying(false)} />
          </div>
          <div className="transport">
            <button className="btn btn-sm" onClick={() => { setPlaying(false); seek(0); }} title="처음으로 (Home)">⏮</button>
            <button className="btn btn-sm" onClick={() => { setPlaying(false); seek(time - 1); }} title="1초 뒤로 (⇧←)">−1s</button>
            <button className="btn btn-primary play-btn" onClick={() => setPlaying(x => !x)} title="재생 / 정지 (Space)">{playing ? '❚❚' : '▶'}</button>
            <button className="btn btn-sm" onClick={() => { setPlaying(false); seek(time + 1); }} title="1초 앞으로 (⇧→)">+1s</button>
            <button className="btn btn-sm" onClick={() => { setPlaying(false); seek(total); }} title="끝으로 (End)">⏭</button>
            <span className="mono timecode">{fmtSec1(time)} / {fmtSec1(total)}</span>
            <span className="zoom muted small">
              <button className="btn btn-xs" onClick={() => zoom(pps / 1.25)} title="축소 (−)">−</button>
              <input type="range" min={PPS_MIN} max={PPS_MAX} value={Math.round(pps)} onChange={e => zoom(+e.target.value)} aria-label="타임라인 확대" />
              <button className="btn btn-xs" onClick={() => zoom(pps * 1.25)} title="확대 (+)">＋</button>
              <button className="btn btn-xs" onClick={fitZoom} title="전체가 보이게">맞춤</button>
            </span>
          </div>
        </div>
        <Inspector view={view} tl={tl} item={selected} clip={inspectorClip} videoSec={selected ? videoSec(selected) : undefined} canSplit={canSplit}
          onItem={updItem} onRemove={() => selectedId && removeItem(selectedId)} onSplit={() => splitAtPlayhead()} onDuplicate={() => selectedId && duplicate(selectedId)}
          onTrimToPlayhead={trimToPlayhead} onSettings={s => change({ ...tl, settings: { ...tl.settings, ...s } })} setView={setView} />
      </div>

      <TimelineView tl={tl} clips={clips} scenes={view.scenes} videoSec={videoSec} videoUrl={it => videoUrlOf(it.clipId, it.takeId)} w={w} h={h} time={time} pps={pps} playing={playing}
        selectedId={selectedId} onSelect={id => { setSelectedId(id); setPickedClip(null); }} onSeek={seek} onZoom={zoom}
        onChange={onTimelineChange} onDropClip={(id, idx) => addClip(id, idx)} onContext={(item, x, y) => setMenu({ item, x, y })} />
      {menu && <ContextMenu x={menu.x} y={menu.y} items={menuItems(menu.item)} onClose={() => setMenu(null)} />}
      {help && <ShortcutHelp onClose={() => setHelp(false)} />}
    </div>
  );
}
