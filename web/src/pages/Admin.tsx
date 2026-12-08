// 관리자 화면 — 운영 통계 · 사용자 관리 · 감사 로그
import { useCallback, useEffect, useState } from 'react';
import { api, fmtBytes } from '../api';
import { useAuth } from '../auth';
import { notify, notifyError } from '../components/Toast';

interface Row { id: number; email: string; name: string; role: 'admin' | 'user'; disabled: boolean; projects: number; createdAt: string; lastLoginAt: string | null; usage: { claudeUsd: number; videoSec: number; ttsChars: number } }
interface Audit { id: number; ts: string; user_email: string | null; action: string; target_type: string | null; target_id: string | null; ip: string | null; detail: string | null }

const ACTION_GROUPS = [['', '전체'], ['auth.', '로그인·계정'], ['project.', '프로젝트'], ['pipeline.', '생성'], ['render.', '내보내기'], ['asset.', '자료'], ['admin.', '관리']];

export function Admin() {
  const { user } = useAuth();
  const [stats, setStats] = useState<any>(null), [users, setUsers] = useState<Row[]>([]);
  const [audit, setAudit] = useState<{ items: Audit[]; total: number }>({ items: [], total: 0 });
  const [action, setAction] = useState(''), [page, setPage] = useState(0);
  const PAGE = 15;
  const [form, setForm] = useState({ email: '', name: '', password: '', role: 'user' }), [creating, setCreating] = useState(false);
  const loadUsers = useCallback(() => api<Row[]>('GET', '/api/admin/users').then(setUsers).catch(notifyError), []);
  useEffect(() => { api('GET', '/api/admin/stats').then(setStats).catch(notifyError); loadUsers(); }, [loadUsers]);
  useEffect(() => { api('GET', `/api/admin/audit?limit=${PAGE}&offset=${page * PAGE}&action=${encodeURIComponent(action)}`).then(setAudit).catch(notifyError); }, [action, page]);
  const patch = async (u: Row, body: object) => { try { await api('PATCH', `/api/admin/users/${u.id}`, body); notify('저장했습니다', 'success'); loadUsers(); } catch (e) { notifyError(e); } };

  const create = async (e: React.FormEvent) => {
    e.preventDefault(); setCreating(true);
    try { await api('POST', '/api/admin/users', { email: form.email, name: form.name || undefined, password: form.password, role: form.role }); notify('계정을 만들었습니다', 'success'); setForm({ email: '', name: '', password: '', role: 'user' }); loadUsers(); }
    catch (x) { notifyError(x); } finally { setCreating(false); }
  };

  if (user?.role !== 'admin') return <div className="page"><div className="note-err">관리자만 볼 수 있는 화면입니다.</div></div>;
  const stat = (label: string, value: string | number, sub?: string) => <div className="stat-card card"><span className="muted small">{label}</span><b>{value}</b>{sub && <span className="muted small">{sub}</span>}</div>;
  return (
    <div className="page wide admin">
      <div className="row-between"><h1>관리자</h1><a className="btn btn-sm" href="/api/docs" target="_blank" rel="noreferrer">API 문서</a></div>
      {stats && <div className="stat-grid">
        {stat('사용자', stats.users, `활성 세션 ${stats.activeSessions}`)}
        {stat('프로젝트', stats.projects, Object.entries(stats.projectsByStatus).map(([k, v]) => `${k} ${v}`).join(' · '))}
        {stat('실행 중', `${stats.runningPipelines} 생성 · ${stats.runningRenders} 내보내기`)}
        {stat('저장 용량', fmtBytes(stats.diskBytes))}
        {stat('API 사용량', `$${stats.usage.claudeUsd}`, `Claude ${stats.usage.claudeCalls}회 · TTS ${stats.usage.ttsChars.toLocaleString()}자 · 영상 ${stats.usage.videoSec}초`)}
      </div>}

      <section className="card">
        <h3>사용자</h3>
        <table className="table">
          <thead><tr><th>이메일</th><th>이름</th><th>권한</th><th>프로젝트</th><th>사용량</th><th>마지막 로그인</th><th></th></tr></thead>
          <tbody>{users.map(u => (
            <tr key={u.id} className={u.disabled ? 'dim' : ''}>
              <td>{u.email}{u.id === user.id && <span className="badge badge-gray"> 나</span>}</td><td>{u.name}</td>
              <td><select value={u.role} disabled={u.id === user.id} onChange={e => patch(u, { role: e.target.value })}><option value="user">일반</option><option value="admin">관리자</option></select></td>
              <td>{u.projects}</td><td className="muted small">Claude ${u.usage.claudeUsd} · 영상 {u.usage.videoSec}초 · TTS {u.usage.ttsChars.toLocaleString()}자</td><td className="muted small">{u.lastLoginAt?.slice(0, 16) ?? '—'}</td>
              <td>{u.id !== user.id && <button className="btn btn-xs" onClick={() => patch(u, { disabled: !u.disabled })}>{u.disabled ? '활성화' : '비활성화'}</button>}</td>
            </tr>))}</tbody>
        </table>
        <form className="grid3 create-user" onSubmit={create}>
          <label>이메일<input type="email" required value={form.email} onChange={e => setForm({ ...form, email: e.target.value })} /></label>
          <label>이름 <span className="muted">(선택)</span><input maxLength={40} value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} /></label>
          <label>임시 비밀번호 <span className="muted">8자 이상, 글자와 숫자</span><input type="text" required minLength={8} value={form.password} onChange={e => setForm({ ...form, password: e.target.value })} /></label>
          <label>권한<select value={form.role} onChange={e => setForm({ ...form, role: e.target.value })}><option value="user">일반</option><option value="admin">관리자</option></select></label>
          <div className="submit-cell"><button className="btn btn-primary" disabled={creating}>{creating ? '만드는 중…' : '계정 만들기'}</button></div>
        </form>
      </section>

      <section className="card">
        <div className="row-between"><h3>감사 로그 <span className="muted small">{audit.total.toLocaleString()}건</span></h3>
          <div className="seg">{ACTION_GROUPS.map(([k, l]) => <button key={k} className={action === k ? 'on' : ''} onClick={() => { setAction(k); setPage(0); }}>{l}</button>)}</div></div>
        <table className="table">
          <thead><tr><th>시각</th><th>사용자</th><th>동작</th><th>대상</th><th>IP</th></tr></thead>
          <tbody>{audit.items.map(a => (
            <tr key={a.id}><td className="mono nowrap">{a.ts.slice(5, 19)}</td><td>{a.user_email ?? '—'}</td><td><code>{a.action}</code></td>
              <td className="muted small">{a.target_type ? `${a.target_type} ${a.target_id ?? ''}` : ''}{a.detail ? ` · ${a.detail.slice(0, 60)}` : ''}</td><td className="mono small">{a.ip}</td></tr>))}</tbody>
        </table>
        <div className="row gap pager">
          <button className="btn btn-sm" disabled={page === 0} onClick={() => setPage(p => p - 1)}>이전</button>
          <span className="muted small">{page + 1} / {Math.max(1, Math.ceil(audit.total / PAGE))}</span>
          <button className="btn btn-sm" disabled={(page + 1) * PAGE >= audit.total} onClick={() => setPage(p => p + 1)}>다음</button>
        </div>
      </section>
    </div>
  );
}
