// 정적 파일 응답 — 영상 탐색을 위한 Range 지원, SPA 폴백
import fs from 'node:fs';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';

export const MIME: Record<string, string> = {
  '.mp3': 'audio/mpeg', '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.srt': 'text/plain; charset=utf-8', '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.woff2': 'font/woff2',
};

export function sendFile(req: IncomingMessage, res: ServerResponse, file: string, opts: { download?: string; cache?: string } = {}) {
  const stat = fs.statSync(file); const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
  const headers: Record<string, string | number> = { 'content-type': type, 'accept-ranges': 'bytes', 'cache-control': opts.cache || 'no-cache' };
  if (opts.download) headers['content-disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(opts.download)}`;
  const m = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
  if (m && (m[1] || m[2])) {
    const start = m[1] ? +m[1] : Math.max(0, stat.size - +m[2]); const end = m[1] && m[2] ? Math.min(+m[2], stat.size - 1) : stat.size - 1;
    if (start > end || start >= stat.size) { res.writeHead(416, { 'content-range': `bytes */${stat.size}` }); return res.end(); }
    res.writeHead(206, { ...headers, 'content-range': `bytes ${start}-${end}/${stat.size}`, 'content-length': end - start + 1 });
    return fs.createReadStream(file, { start, end }).pipe(res);
  }
  res.writeHead(200, { ...headers, 'content-length': stat.size });
  fs.createReadStream(file).pipe(res);
}

// web/dist 서빙 — 파일이 없으면 SPA 진입점(index.html). 해시가 붙은 에셋은 오래 캐시한다.
export function serveDist(req: IncomingMessage, res: ServerResponse, dist: string, urlPath: string): boolean {
  const file = path.join(dist, urlPath === '/' ? 'index.html' : urlPath);
  if (file.startsWith(dist + path.sep) && fs.existsSync(file) && fs.statSync(file).isFile()) {
    sendFile(req, res, file, { cache: urlPath.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache' }); return true;
  }
  const index = path.join(dist, 'index.html');
  if (fs.existsSync(index)) { sendFile(req, res, index); return true; }
  return false;
}
