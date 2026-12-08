// AI 역사 교육 영상 자동 제작 플랫폼 — 서버 진입점
// 서버 구성은 app.ts, 설정은 settings.ts, 로그인·권한은 modules/auth, API 라우트는 modules/*에 있다.
import path from 'node:path';
import { ROOT, OUTPUT_ROOT } from './config.ts';
import { settings } from './settings.ts';
import { logger } from './core/logger.ts';
import { createApp } from './app.ts';
import { recoverInterrupted, resumeInterrupted, runs, shutdownRuns } from './pipeline/orchestrator.ts';
import { renderJobsDb } from './db/jobs.ts';
import { sessions } from './db/users.ts';
import { db } from './db.ts';

const toResume = recoverInterrupted();
const interrupted = renderJobsDb.failInterrupted();
if (interrupted) logger.warn('재시작으로 중단된 렌더 작업을 정리했습니다', { count: interrupted });
sessions.purgeExpired();
setInterval(() => sessions.purgeExpired(), 3600_000).unref();   // 만료된 세션은 매시간 정리

const app = createApp();

if (!settings.isProd) {
  // 개발: Vite 미들웨어로 프론트엔드를 같은 포트에서 서빙(HMR 포함)
  const { createServer } = await import('vite');
  const vite = await createServer({ configFile: path.join(ROOT, 'web', 'vite.config.ts'), root: path.join(ROOT, 'web'), server: { middlewareMode: true, ws: { server: app.server } } as any, appType: 'spa' });
  app.fallback = (req, res, next) => vite.middlewares(req, res, next);
}

const port = await app.listen(settings.port);
logger.info('서버 시작', { url: `http://localhost:${port}`, mode: settings.isProd ? 'production' : 'dev', auth: settings.authRequired ? 'required' : 'off', output: OUTPUT_ROOT });
if (!settings.authRequired) logger.warn('AUTH_REQUIRED=false — 로그인 없이 모든 요청이 관리자 권한으로 처리됩니다 (로컬 개발 전용)');

if (process.env.AUTO_RESUME !== '0') resumeInterrupted(toResume);

// 정상 종료: 새 요청 거절 → 진행 중 파이프라인 중지 요청 → 연결 정리 → DB 닫기
let closing = false;
async function shutdown(signal: string) {
  if (closing) return; closing = true;
  logger.info('종료 신호를 받았습니다', { signal, runningPipelines: runs.size });
  shutdownRuns();
  await app.close(4000);
  try { db.close(); } catch { /* 이미 닫힘 */ }
  logger.info('종료 완료');
  process.exit(0);
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('unhandledRejection', e => logger.error('처리되지 않은 Promise 거절', { err: String((e as Error)?.message ?? e) }));
