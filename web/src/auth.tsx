// 로그인 상태 — 앱 전체에서 useAuth()로 쓴다
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api } from './api';

export interface User { id: number; email: string; name: string; role: 'admin' | 'user' }
interface AuthState {
  status: 'loading' | 'anon' | 'authed'; user: User | null; authRequired: boolean; allowSignup: boolean; firstUser: boolean;
  login(email: string, password: string): Promise<void>;
  signup(email: string, password: string, name: string): Promise<void>;
  logout(): Promise<void>;
}
const Ctx = createContext<AuthState>(null as any);
export const useAuth = () => useContext(Ctx);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [s, setS] = useState<Omit<AuthState, 'login' | 'signup' | 'logout'>>({ status: 'loading', user: null, authRequired: true, allowSignup: true, firstUser: false });
  const refresh = useCallback(async () => {
    const info = await api('GET', '/api/auth/status').catch(() => ({ authRequired: true, allowSignup: true, firstUser: false }));
    try { const me = await api('GET', '/api/auth/me'); setS({ status: 'authed', user: me.user, ...info }); }
    catch { setS({ status: 'anon', user: null, ...info }); }
  }, []);
  useEffect(() => { refresh(); const on = () => setS(x => ({ ...x, status: 'anon', user: null })); addEventListener('auth:expired', on); return () => removeEventListener('auth:expired', on); }, [refresh]);
  const value = useMemo<AuthState>(() => ({
    ...s,
    login: async (email, password) => { await api('POST', '/api/auth/login', { email, password }); await refresh(); },
    signup: async (email, password, name) => { await api('POST', '/api/auth/signup', { email, password, name: name || undefined }); await refresh(); },
    logout: async () => { await api('POST', '/api/auth/logout').catch(() => {}); location.hash = '#/'; await refresh(); },
  }), [s, refresh]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
