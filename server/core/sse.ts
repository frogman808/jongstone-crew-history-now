// Server-Sent Events — 연결을 열어 두고 변화가 있을 때만 이벤트를 밀어 준다 (폴링 대체)
import type { RequestContext } from './http.ts';

export interface SseStream { send(event: string, data: unknown): void; onClose(fn: () => void): void; close(): void }

export function openSse(ctx: RequestContext): SseStream {
  const { res, req } = ctx;
  res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache, no-transform', connection: 'keep-alive', 'x-accel-buffering': 'no' });
  res.write('retry: 3000\n\n');
  ctx.handled = true;
  const closers: (() => void)[] = [];
  let closed = false;
  const close = () => { if (closed) return; closed = true; for (const f of closers) f(); if (!res.writableEnded) res.end(); };
  req.on('close', close);
  const beat = setInterval(() => { if (!closed) res.write(': ping\n\n'); }, 15_000);
  closers.push(() => clearInterval(beat));
  return {
    send: (event, data) => { if (!closed) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); },
    onClose: fn => { closers.push(fn); },
    close,
  };
}
