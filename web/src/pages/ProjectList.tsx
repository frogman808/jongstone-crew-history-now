import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import { useAuth } from '../auth';
import type { Project, ProjectList as ListResponse } from '../types';
import { StatusBadge } from '../components/Badges';
import { notify, notifyError } from '../components/Toast';

const STYLE_KO: Record<string, string> = { casual: '캐주얼', real: '실사', anime: '애니메이션' };
const STATUS_FILTERS: [string, string][] = [['', '전체'], ['plan_ready', '기획 완료'], ['needs_assets', '이미지 요청'], ['draft', '작성 중'], ['running', '생성 중'], ['done', '완료'], ['partial', '일부 실패'], ['failed', '실패']];
const PAGE_SIZE = 12;

export function ProjectList() {
  const { user, authRequired } = useAuth();
  const [data, setData] = useState<ListResponse | null>(null);
  const [q, setQ] = useState(''), [debounced, setDebounced] = useState('');
  const [status, setStatus] = useState(''), [sort, setSort] = useState('newest'), [page, setPage] = useState(1);
  useEffect(() => { const t = setTimeout(() => { setDebounced(q); setPage(1); }, 250); return () => clearTimeout(t); }, [q]);

  const load = useCallback(() => {
    const qs = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE), sort, ...(debounced && { q: debounced }), ...(status && { status }) });
    return api<ListResponse>('GET', `/api/projects?${qs}`).then(setData).catch(notifyError);
  }, [debounced, status, sort, page]);
  useEffect(() => { load(); }, [load]);
  // 생성 중인 프로젝트가 있으면 상태가 바뀌는 걸 따라간다
  useEffect(() => { if (!data?.items.some(p => p.running)) return; const t = setInterval(load, 4000); return () => clearInterval(t); }, [data, load]);

  const del = async (p: Project) => {
    if (!confirm(`"${p.title || p.topic}" 프로젝트와 생성된 파일을 모두 지울까요?`)) return;
    try { await api('DELETE', `/api/projects/${p.id}`); notify('삭제했습니다', 'success'); load(); } catch (e) { notifyError(e); }
  };
  const dup = async (p: Project) => {
    try { const v = await api('POST', `/api/projects/${p.id}/duplicate`); notify('복제했습니다 — 같은 사료·사진으로 다시 만들 수 있어요', 'success'); location.hash = `#/p/${v.project.id}/progress`; } catch (e) { notifyError(e); }
  };
  const total = data ? Object.values(data.counts).reduce((a, b) => a + b, 0) : 0;
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  return (
    <div className="page">
      <section className="hero">
        <div>
          <h1>사료와 사진을 넣으면, 역사 영상이 나옵니다</h1>
          <p className="muted">Fact 기반 텍스트 · 레퍼런스 사진 · 스타일만 고르면 기획서 → 씬 대본 → 15초 클립 → 내레이션 → AI 영상 → 최종 편집본까지 자동으로 만들고, 타임라인에서 원하는 씬만 골라 교체할 수 있습니다.</p>
        </div>
        <a className="btn btn-primary btn-lg" href="#/new">＋ 새 영상 만들기</a>
      </section>

      {data && (
        <div className="stat-row">
          <div className="stat-tile grad"><span>전체 프로젝트</span><b>{total}<small>개</small></b></div>
          <div className="stat-tile run"><span>생성 중</span><b>{data.counts.running ?? 0}<small>개</small></b></div>
          <div className="stat-tile"><span>완료</span><b>{data.counts.done ?? 0}<small>개</small></b></div>
        </div>
      )}

      <div className="list-toolbar">
        <h2 className="section-title">프로젝트 <span className="muted small">{total}개</span></h2>
        <div className="row gap wrap">
          <input className="search" type="search" placeholder="제목·주제 검색" value={q} onChange={e => setQ(e.target.value)} />
          <select className="sort" value={sort} onChange={e => { setSort(e.target.value); setPage(1); }}>
            <option value="newest">최신순</option><option value="oldest">오래된순</option><option value="title">제목순</option>
          </select>
        </div>
      </div>
      <div className="chips">
        {STATUS_FILTERS.map(([k, label]) => {
          const n = k ? data?.counts[k] ?? 0 : total;
          if (k && !n && status !== k) return null;
          return <button key={k} className={`chip-btn ${status === k ? 'on' : ''}`} onClick={() => { setStatus(k); setPage(1); }}>{label} <span className="muted">{n}</span></button>;
        })}
      </div>

      {!data ? <div className="muted">불러오는 중…</div> : !data.items.length ? (
        <div className="empty">{debounced || status ? '조건에 맞는 프로젝트가 없습니다.' : '아직 만든 영상이 없습니다.'}</div>
      ) : (
        <div className="cards">
          {data.items.map(p => (
            <div key={p.id} className="card project-card">
              <a href={`#/p/${p.id}/progress`} className="project-link">
                <div className="project-thumb">{p.export_url ? <video src={p.export_url + '#t=1'} muted preload="metadata" /> : <span>{STYLE_KO[p.style]}</span>}</div>
                <div className="project-body">
                  <div className="row-between"><b>{p.title || p.topic || '제목 없음'}</b><StatusBadge status={p.running ? 'running' : p.status} /></div>
                  <div className="muted small">{STYLE_KO[p.style]} · {p.target_sec}초 · {p.aspect} · 클립 {p.clip_count ?? 0}개</div>
                  <div className="muted small">{p.created_at?.slice(0, 16)}{authRequired && user?.role === 'admin' && p.owner_email ? ` · ${p.owner_email}` : ''}</div>
                </div>
              </a>
              <div className="card-actions">
                <button className="btn btn-ghost btn-xs" title="같은 사료·설정·사진으로 새 프로젝트" onClick={() => dup(p)}>복제</button>
                <button className="btn btn-ghost btn-xs" onClick={() => del(p)}>삭제</button>
              </div>
            </div>
          ))}
        </div>
      )}
      {pages > 1 && (
        <div className="row gap pager center">
          <button className="btn btn-sm" disabled={page <= 1} onClick={() => setPage(p => p - 1)}>이전</button>
          <span className="muted small">{page} / {pages}</span>
          <button className="btn btn-sm" disabled={page >= pages} onClick={() => setPage(p => p + 1)}>다음</button>
        </div>
      )}
    </div>
  );
}
