// 구조화 로그 — 운영에서는 한 줄 JSON(수집기 친화), 개발에서는 사람이 읽기 쉬운 한 줄
import { settings } from '../settings.ts';

type Level = 'debug' | 'info' | 'warn' | 'error';
const ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };

export interface Logger {
  debug(msg: string, f?: Record<string, unknown>): void;
  info(msg: string, f?: Record<string, unknown>): void;
  warn(msg: string, f?: Record<string, unknown>): void;
  error(msg: string, f?: Record<string, unknown>): void;
  child(base: Record<string, unknown>): Logger;
}

export function createLogger(base: Record<string, unknown> = {}, level: Level = settings.logLevel, json = settings.isProd): Logger {
  const emit = (lv: Level, msg: string, f?: Record<string, unknown>) => {
    if (ORDER[lv] < ORDER[level]) return;
    const rec = { ...base, ...f };
    const out = lv === 'error' || lv === 'warn' ? process.stderr : process.stdout;
    if (json) out.write(JSON.stringify({ ts: new Date().toISOString(), level: lv, msg, ...rec }) + '\n');
    else {
      const kv = Object.entries(rec).map(([k, v]) => `${k}=${typeof v === 'string' ? v : JSON.stringify(v)}`).join(' ');
      out.write(`${new Date().toISOString().slice(11, 23)} ${lv.toUpperCase().padEnd(5)} ${msg}${kv ? '  ' + kv : ''}\n`);
    }
  };
  return {
    debug: (m, f) => emit('debug', m, f), info: (m, f) => emit('info', m, f), warn: (m, f) => emit('warn', m, f), error: (m, f) => emit('error', m, f),
    child: b => createLogger({ ...base, ...b }, level, json),
  };
}

export const logger = createLogger();
