// 운영 엔드포인트 — 상태 확인(liveness/readiness)·지표·API 문서·화면 메타
import fs from 'node:fs';
import { execFile } from 'node:child_process';
import type { Route } from '../../core/http.ts';
import { DATA, GEN_MODES, ROLES, ROLE_KO } from '../../config.ts';
import { db } from '../../db.ts';
import { credits } from '../../credits.ts';
import { renderMetrics } from '../../core/metrics.ts';
import { forbidden, unavailable } from '../../core/errors.ts';
import { STYLES } from '../../pipeline/styles.ts';
import { listMgStyles } from '../../pipeline/lemo/catalog.ts';
import { listVoices } from '../../pipeline/tts.ts';
import { charVoiceList } from '../../pipeline/voices.ts';
import { migrationStatus } from '../../db/migrate.ts';

export const VERSION = '0.2.0';

const ffmpegOk = () => new Promise<boolean>(r => execFile('ffmpeg', ['-version'], e => r(!e)));
let ffmpegCache: { at: number; ok: boolean } | null = null;
async function ffmpegAvailable() {
  if (!ffmpegCache || Date.now() - ffmpegCache.at > 60_000) ffmpegCache = { at: Date.now(), ok: await ffmpegOk() };
  return ffmpegCache.ok;
}

export function systemRoutes(getRoutes: () => Route[], openapi: () => unknown, docs: () => string): Route[] {
  return [
    { method: 'GET', path: '/api/healthz', tag: '시스템', auth: 'public', summary: '생존 확인 (liveness) — 프로세스가 응답하는지', handler: () => ({ status: 'ok', version: VERSION, uptimeSec: Math.round(process.uptime()) }) },
    {
      method: 'GET', path: '/api/readyz', tag: '시스템', auth: 'public', summary: '준비 확인 (readiness) — DB·저장소·FFmpeg·마이그레이션',
      async handler(ctx) {
        const checks: Record<string, { ok: boolean; detail?: string }> = {};
        try { db.prepare('SELECT 1').get(); checks.database = { ok: true }; } catch (e: any) { checks.database = { ok: false, detail: e.message }; }
        try { fs.accessSync(DATA, fs.constants.W_OK); checks.storage = { ok: true }; } catch (e: any) { checks.storage = { ok: false, detail: e.message }; }
        checks.ffmpeg = { ok: await ffmpegAvailable() };
        const pending = migrationStatus(db).filter(m => !m.applied).length;
        checks.migrations = { ok: pending === 0, detail: pending ? `${pending}개 미적용` : undefined };
        const ok = Object.values(checks).every(c => c.ok);
        if (!ok) throw unavailable('준비되지 않았습니다', { checks });
        void ctx;
        return { status: 'ready', checks };
      },
    },
    {
      method: 'GET', path: '/api/metrics', tag: '시스템', auth: 'public', summary: 'Prometheus 지표 (관리자 로그인 또는 METRICS_PUBLIC=true)',
      handler(ctx) {
        if (!ctx.settings.metricsPublic && ctx.settings.authRequired && ctx.user?.role !== 'admin') throw forbidden('관리자만 볼 수 있습니다');
        ctx.sendText(renderMetrics(), 'text/plain; version=0.0.4; charset=utf-8');
      },
    },
    { method: 'GET', path: '/api/openapi.json', tag: '시스템', auth: 'public', summary: 'OpenAPI 명세', handler: () => openapi() },
    { method: 'GET', path: '/api/docs', tag: '시스템', auth: 'public', summary: 'API 문서 페이지', handler: ctx => ctx.sendText(docs(), 'text/html; charset=utf-8') },
    { method: 'GET', path: '/api/health', tag: '시스템', auth: 'user', summary: '외부 API 잔여 크레딧 (캐시 60초)', handler: () => credits() },
    { method: 'GET', path: '/api/credits', tag: '시스템', auth: 'user', summary: '외부 API 잔여 크레딧 (새로 조회)', handler: () => credits(true) },
    {
      method: 'GET', path: '/api/meta', tag: '시스템', auth: 'user', summary: '화면 구성용 메타 (스타일·역할·목소리·생성 모드)',
      async handler() {
        void getRoutes;
        return {
          styles: Object.values(STYLES).map(({ id, name, desc }) => ({ id, name, desc })),
          mgStyles: listMgStyles(),
          roles: ROLES.map(r => ({ id: r, name: ROLE_KO[r] })), voices: await listVoices(), charVoices: charVoiceList(),
          modes: [
            { id: 'full', name: '실제 생성', desc: 'Claude + ElevenLabs + Runway 영상 (크레딧 사용)' },
            { id: 'saver', name: '영상 절약', desc: '대본·음성·프롬프트는 실제, 영상은 사진 모션 (Runway 크레딧 0)' },
            { id: 'offline', name: '오프라인 테스트', desc: '외부 API 없이 전 과정 모의 실행 (비용 0)' },
          ].filter(m => (GEN_MODES as readonly string[]).includes(m.id)),
        };
      },
    },
  ];
}
