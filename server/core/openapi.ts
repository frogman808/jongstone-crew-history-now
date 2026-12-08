// OpenAPI 3 명세 자동 생성 — 라우트 테이블에서 만들기 때문에 코드와 문서가 어긋나지 않는다
import type { Route } from './http.ts';
import type { Schema } from './validate.ts';

function jsonSchema(s: Schema): any {
  switch (s.type) {
    case 'string': return { type: 'string', ...(s.enum && { enum: [...s.enum] }), ...(s.min !== undefined && { minLength: s.min }), ...(s.max !== undefined && { maxLength: s.max }), ...(s.format && { format: s.format }) };
    case 'number': case 'integer': return { type: s.type, ...(s.min !== undefined && { minimum: s.min }), ...(s.max !== undefined && { maximum: s.max }) };
    case 'boolean': return { type: 'boolean' };
    case 'array': return { type: 'array', items: jsonSchema(s.items), ...(s.max !== undefined && { maxItems: s.max }) };
    case 'object': return { type: 'object', properties: Object.fromEntries(Object.entries(s.props).map(([k, v]) => [k, jsonSchema(v)])), required: Object.entries(s.props).filter(([, v]) => !(v as any).optional).map(([k]) => k) };
    default: return {};
  }
}

export function buildOpenApi(routes: Route[], version: string) {
  const paths: Record<string, any> = {};
  for (const r of routes) {
    const p = r.path.replace(/:(\w+)/g, '{$1}');
    const params = [...r.path.matchAll(/:(\w+)/g)].map(m => ({ name: m[1], in: 'path', required: true, schema: { type: 'integer' } }));
    (paths[p] ||= {})[r.method.toLowerCase()] = {
      tags: [r.tag], summary: r.summary,
      ...(params.length && { parameters: params }),
      ...(r.auth !== 'public' && { security: [{ cookieAuth: [] }, { bearerAuth: [] }] }),
      ...(r.body && { requestBody: { required: true, content: { 'application/json': { schema: jsonSchema(r.body) } } } }),
      ...(r.multipart && { requestBody: { required: true, content: { 'multipart/form-data': { schema: { type: 'object' } } } } }),
      responses: {
        '200': { description: '성공' },
        ...(r.body && { '400': { description: '검증 실패' } }),
        ...(r.auth !== 'public' && { '401': { description: '로그인 필요' } }),
        ...(r.auth === 'admin' && { '403': { description: '관리자 전용' } }),
        ...(r.resource && { '404': { description: '없거나 내 소유가 아님' } }),
        '429': { description: '요청 과다' },
      },
      'x-auth': r.auth,
    };
  }
  return {
    openapi: '3.0.3',
    info: { title: '히스토리 나우 (History Now) API', version, description: '사료 텍스트·사진 → 기획서 → 대본 → 클립 → 영상 → 편집·내보내기. 인증은 HttpOnly 세션 쿠키 또는 Authorization: Bearer 토큰.' },
    paths,
    components: { securitySchemes: { cookieAuth: { type: 'apiKey', in: 'cookie', name: 'hvs_sid' }, bearerAuth: { type: 'http', scheme: 'bearer' } } },
  };
}

const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

// 외부 CDN 없이 보이는 간단한 API 문서 페이지
export function docsHtml(spec: ReturnType<typeof buildOpenApi>): string {
  const rows: string[] = [];
  const byTag = new Map<string, string[]>();
  for (const [path, ops] of Object.entries(spec.paths)) for (const [method, op] of Object.entries<any>(ops)) {
    const line = `<tr><td><span class="m ${method}">${method.toUpperCase()}</span></td><td><code>${esc(path)}</code></td><td>${esc(op.summary)}</td><td>${op['x-auth'] === 'public' ? '공개' : op['x-auth'] === 'admin' ? '관리자' : '로그인'}</td></tr>`;
    (byTag.get(op.tags[0]) || byTag.set(op.tags[0], []).get(op.tags[0])!).push(line);
  }
  for (const [tag, lines] of byTag) rows.push(`<h2>${esc(tag)}</h2><table>${lines.join('')}</table>`);
  return `<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>API 문서</title>
<style>body{font:14px/1.5 -apple-system,'Apple SD Gothic Neo','Noto Sans KR',sans-serif;max-width:980px;margin:32px auto;padding:0 16px;color:#111}h1{font-size:26px}h2{font-size:16px;margin:28px 0 8px}
table{width:100%;border-collapse:collapse}td{padding:7px 8px;border-bottom:1px solid #eee;vertical-align:top}code{font:12px ui-monospace,Menlo,monospace}
.m{display:inline-block;min-width:54px;text-align:center;font:700 11px sans-serif;padding:3px 6px;border-radius:6px;color:#fff;background:#555}.get{background:#12a150}.post{background:#1428a0}.put,.patch{background:#b86e00}.delete{background:#d92d20}
.muted{color:#777}</style><h1>${esc(spec.info.title)}</h1><p class="muted">v${esc(spec.info.version)} · ${esc(spec.info.description)} · <a href="/api/openapi.json">openapi.json</a></p>${rows.join('')}</html>`;
}
