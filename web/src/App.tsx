import { useEffect, useState } from 'react';
import { api } from './api';
import { useAuth } from './auth';
import type { Meta } from './types';
import { CreditBar } from './components/CreditBar';
import { Toaster } from './components/Toast';
import { ProjectList } from './pages/ProjectList';
import { NewProject } from './pages/NewProject';
import { ProjectPage } from './pages/ProjectPage';
import { Login } from './pages/Login';
import { Admin } from './pages/Admin';
import { Landing } from './pages/Landing';

// 해시 라우팅: #/ · #/new · #/admin · #/p/:id/:tab
function useHash() {
  const [hash, setHash] = useState(location.hash || '#/');
  useEffect(() => { const on = () => setHash(location.hash || '#/'); addEventListener('hashchange', on); return () => removeEventListener('hashchange', on); }, []);
  return hash;
}
export const go = (h: string) => { location.hash = h; };

export function App() {
  const hash = useHash();
  const auth = useAuth();
  const [meta, setMeta] = useState<Meta | null>(null);
  useEffect(() => { if (auth.status === 'authed') api<Meta>('GET', '/api/meta').then(setMeta).catch(() => {}); else setMeta(null); }, [auth.status]);

  if (auth.status === 'loading') return <div className="loading">불러오는 중…</div>;
  // 비로그인: 소개 화면이 먼저, '시작하기'를 누르면 로그인 (#/login)
  if (auth.status === 'anon') return hash.startsWith('#/login') ? <><Login /><Toaster /></> : <Landing authed={false} onStart={() => go('#/login')} />;
  if (hash.startsWith('#/welcome')) return <Landing authed onStart={() => go('#/')} />;

  const m = hash.match(/^#\/p\/(\d+)(?:\/(\w+))?/);
  const editor = m?.[2] === 'editor';
  return (
    <div className={`app ${editor ? 'app-editor' : ''}`}>
      <header className="topbar">
        <a className="brand" href="#/"><img className="brand-mark" src="/logo.png" alt="" /><span>히스토리 나우<small>History Now</small></span></a>
        <CreditBar />
        <div className="user-menu">
          {auth.user?.role === 'admin' && auth.authRequired && <a className={`btn btn-sm btn-ghost ${hash.startsWith('#/admin') ? 'on' : ''}`} href="#/admin">관리자</a>}
          {auth.authRequired && <>
            <span className="muted small user-name" title={auth.user?.email}>{auth.user?.name || auth.user?.email}</span>
            <button className="btn btn-sm btn-ghost" onClick={() => auth.logout()}>로그아웃</button>
          </>}
        </div>
      </header>
      <main className="main">
        {hash.startsWith('#/admin') ? <Admin />
          : !meta ? <div className="loading">불러오는 중…</div>
          : hash.startsWith('#/new') ? <NewProject key={hash} meta={meta} resumeId={+(hash.match(/^#\/new\/(\d+)/)?.[1] || 0) || undefined} />
          : m ? <ProjectPage id={+m[1]} tab={(m[2] as any) || 'progress'} meta={meta} />
          : <ProjectList />}
      </main>
      <Toaster />
    </div>
  );
}
