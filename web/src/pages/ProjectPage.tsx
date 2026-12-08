import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api';
import type { Meta, ProjectView } from '../types';
import { StatusBadge } from '../components/Badges';
import { ProgressView } from './ProgressView';
import { PlanView } from './PlanView';
import { Editor } from '../editor/Editor';
import { useProjectStream } from '../hooks/useProjectStream';

type Tab = 'progress' | 'plan' | 'editor';
const TABS: [Tab, string][] = [['progress', '진행 상황'], ['plan', '기획서 · 대본'], ['editor', '타임라인 에디터']];

export function ProjectPage({ id, tab, meta }: { id: number; tab: Tab; meta: Meta }) {
  const [view, setView] = useState<ProjectView | null>(null);
  const [err, setErr] = useState('');
  const viewRef = useRef(view); viewRef.current = view;
  const load = useCallback(() => api<ProjectView>('GET', `/api/projects/${id}`).then(v => { setView(v); setErr(''); }).catch(e => setErr(e.message)), [id]);
  useEffect(() => { setView(null); load(); }, [load]);
  // 서버가 바뀌었다고 알릴 때(SSE)만 다시 불러온다 — 생성·렌더링 중 여부는 폴링 대체 경로에서만 쓴다
  useProjectStream(id, load, () => { const v = viewRef.current; return !!v && (v.project.running || v.clips.some(c => c.busy) || v.render?.status === 'running'); });
  if (err && !view) return <div className="page"><div className="note-err">{err}</div></div>;
  if (!view) return <div className="loading">불러오는 중…</div>;
  const p = view.project;
  return (
    <div className={`project-page ${tab === 'editor' ? 'is-editor' : ''}`}>
      <div className="project-head">
        <div className="project-title">
          <a href="#/" className="muted">프로젝트</a> <span className="muted">/</span> <b>{p.title || p.topic}</b> <StatusBadge status={p.status} />
        </div>
        <nav className="tabs">
          {TABS.map(([k, label]) => <a key={k} href={`#/p/${id}/${k}`} className={tab === k ? 'on' : ''}>{label}</a>)}
        </nav>
      </div>
      {tab === 'progress' && <ProgressView view={view} reload={load} meta={meta} setView={setView} />}
      {tab === 'plan' && <PlanView view={view} meta={meta} reload={load} setView={setView} />}
      {tab === 'editor' && <Editor view={view} meta={meta} reload={load} setView={setView} />}
    </div>
  );
}
