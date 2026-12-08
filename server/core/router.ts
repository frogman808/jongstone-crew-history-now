// 라우트 테이블 — 메서드+경로 패턴으로 핸들러를 찾는다. 라우트마다 인증 수준·검증 스키마·소유권 규칙을 선언한다.
import type { Route } from './http.ts';

interface Compiled { route: Route; rx: RegExp; keys: string[] }

export class Router {
  private table: Compiled[] = [];

  add(...routes: Route[]) {
    for (const route of routes) {
      const keys: string[] = [];
      const rx = new RegExp('^' + route.path.replace(/:(\w+)/g, (_m, k) => { keys.push(k); return '([^/]+)'; }) + '$');
      if (this.table.some(c => c.route.method === route.method && c.route.path === route.path)) throw new Error(`라우트 중복: ${route.method} ${route.path}`);
      this.table.push({ route, rx, keys });
    }
    return this;
  }

  match(method: string, path: string): { route: Route; params: Record<string, string> } | { allow: string[] } | null {
    const allow = new Set<string>();
    for (const c of this.table) {
      const m = c.rx.exec(path); if (!m) continue;
      if (c.route.method === method) return { route: c.route, params: Object.fromEntries(c.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])])) };
      allow.add(c.route.method);
    }
    return allow.size ? { allow: [...allow] } : null;
  }

  list(): Route[] { return this.table.map(c => c.route); }
}
