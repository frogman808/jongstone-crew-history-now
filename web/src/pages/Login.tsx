import { useState } from 'react';
import { useAuth } from '../auth';
import { DEMO } from '../demo/mock';

export function Login() {
  const { login, signup, allowSignup, firstUser } = useAuth();
  const [mode, setMode] = useState<'login' | 'signup'>(firstUser ? 'signup' : 'login');
  const [email, setEmail] = useState(DEMO ? 'demo@historynow.app' : ''), [password, setPassword] = useState(DEMO ? 'demo' : ''), [name, setName] = useState('');
  const [err, setErr] = useState(''), [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setErr(''); setBusy(true);
    try { mode === 'login' ? await login(email, password) : await signup(email, password, name); }
    catch (x: any) { setErr(x.message); } finally { setBusy(false); }
  };
  return (
    <div className="auth">
      <aside className="auth-art">
        <a className="auth-back" href="#/">← 소개 화면</a>
        <div className="auth-art-body">
          <img className="auth-logo" src="/logo.png" alt="" />
          <h1>역사를,<br />영상으로.</h1>
          <p><b>히스토리 나우</b>는 사료와 사진만 넣으면 대본, 목소리, 영상, 편집까지 이어서 만들어 주는 AI 역사 영상 스튜디오입니다.</p>
          <ul className="auth-points">
            <li><i>1</i>사료 근거를 원문과 대조</li>
            <li><i>2</i>모션그래픽 + AI 영상 혼합 제작</li>
            <li><i>3</i>타임라인 에디터로 마무리</li>
          </ul>
        </div>
        <div className="auth-team">History Now · 팀 종스톤크루</div>
      </aside>
      <main className="auth-pane">
        <form className="auth-card" onSubmit={submit}>
          <div className="brand login-brand"><img className="brand-mark" src="/logo.png" alt="" /><span>히스토리 나우<small>History Now</small></span></div>
          <h2>{mode === 'login' ? '다시 만나서 반가워요' : firstUser ? '관리자 계정 만들기' : '회원 가입'}</h2>
          {DEMO && <p className="note-warn small">데모 화면입니다. 이메일과 비밀번호는 아무거나 입력해도 들어가집니다.</p>}
          <p className="muted auth-sub">{mode === 'login' ? '계정으로 로그인해 영상 제작을 이어가세요.' : '이메일과 비밀번호만으로 바로 시작할 수 있어요.'}</p>
          {firstUser && <p className="note-warn small">아직 계정이 없습니다. 지금 만드는 첫 계정이 관리자가 되고, 기존 프로젝트를 이어받습니다.</p>}
          {mode === 'signup' && <label>이름 <span className="muted">(선택)</span><input value={name} onChange={e => setName(e.target.value)} autoComplete="name" maxLength={40} placeholder="홍길동" /></label>}
          <label>이메일<input type="email" value={email} onChange={e => setEmail(e.target.value)} autoComplete="email" required autoFocus placeholder="you@example.com" /></label>
          <label>비밀번호{mode === 'signup' && <span className="muted"> — 8자 이상, 글자와 숫자</span>}
            <input type="password" value={password} onChange={e => setPassword(e.target.value)} autoComplete={mode === 'login' ? 'current-password' : 'new-password'} required minLength={mode === 'signup' ? 8 : 1} placeholder="••••••••" />
          </label>
          {err && <div className="note-err small">{err}</div>}
          <button className="btn btn-primary btn-lg auth-submit" disabled={busy}>{busy ? '확인 중…' : mode === 'login' ? '로그인' : '가입하고 시작'}</button>
          {(allowSignup || firstUser) && !firstUser && (
            <button type="button" className="btn btn-ghost" onClick={() => { setMode(mode === 'login' ? 'signup' : 'login'); setErr(''); }}>
              {mode === 'login' ? '계정이 없나요? 가입하기' : '이미 계정이 있나요? 로그인'}
            </button>
          )}
        </form>
      </main>
    </div>
  );
}
