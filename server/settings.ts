// 서버 설정 — 환경변수를 한 곳에서 읽고 검증한다. 잘못된 값이면 서버가 뜨기 전에 어떤 항목이 왜 틀렸는지 알려 준다.
export interface Settings {
  port: number;
  isProd: boolean;
  authRequired: boolean;       // false면 로그인 없이 쓰는 로컬 개발 모드 (모든 요청이 관리자 권한)
  allowSignup: boolean;        // 첫 가입자(관리자) 이후의 자유 가입 허용 여부
  sessionTtlDays: number;
  cookieSecure: boolean;       // HTTPS 뒤에서 운영할 때 true
  trustProxy: boolean;         // X-Forwarded-For 신뢰 (nginx 등 리버스 프록시 뒤)
  corsOrigins: string[];       // 비어 있으면 같은 출처만
  rateLimit: { authPerMin: number; apiPerMin: number };
  maxUploadMb: number;
  maxJsonKb: number;
  logLevel: 'debug' | 'info' | 'warn' | 'error';
  metricsPublic: boolean;      // /api/metrics를 로그인 없이 열어 둘지 (Prometheus 스크레이프용)
}

type Env = Record<string, string | undefined>;

export function loadSettings(env: Env = process.env): Settings {
  const issues: string[] = [];
  const bool = (k: string, d: boolean) => {
    const v = env[k]?.trim(); if (!v) return d;
    if (/^(1|true|yes|on)$/i.test(v)) return true;
    if (/^(0|false|no|off)$/i.test(v)) return false;
    issues.push(`${k}: true/false 중 하나여야 합니다 (현재 "${v}")`); return d;
  };
  const int = (k: string, d: number, min: number, max: number) => {
    const v = env[k]?.trim(); if (!v) return d;
    const n = Number(v);
    if (!Number.isInteger(n) || n < min || n > max) { issues.push(`${k}: ${min}~${max} 사이의 정수여야 합니다 (현재 "${v}")`); return d; }
    return n;
  };
  const isProd = env.NODE_ENV === 'production';
  const level = (env.LOG_LEVEL || (isProd ? 'info' : 'info')).toLowerCase();
  if (!['debug', 'info', 'warn', 'error'].includes(level)) issues.push(`LOG_LEVEL: debug|info|warn|error (현재 "${level}")`);

  const s: Settings = {
    port: int('PORT', 4300, 1, 65535),
    isProd,
    authRequired: bool('AUTH_REQUIRED', true),
    allowSignup: bool('ALLOW_SIGNUP', true),
    sessionTtlDays: int('SESSION_TTL_DAYS', 7, 1, 90),
    cookieSecure: bool('COOKIE_SECURE', false),
    trustProxy: bool('TRUST_PROXY', false),
    corsOrigins: (env.CORS_ORIGINS || '').split(',').map(x => x.trim()).filter(Boolean),
    rateLimit: { authPerMin: int('RATE_LIMIT_AUTH_PER_MIN', 10, 1, 10_000), apiPerMin: int('RATE_LIMIT_API_PER_MIN', 900, 10, 100_000) },
    maxUploadMb: int('MAX_UPLOAD_MB', 200, 1, 2048),
    maxJsonKb: int('MAX_JSON_KB', 2048, 16, 65_536),
    logLevel: (['debug', 'info', 'warn', 'error'].includes(level) ? level : 'info') as Settings['logLevel'],
    metricsPublic: bool('METRICS_PUBLIC', false),
  };
  if (issues.length) throw new Error(`환경변수 설정 오류:\n  - ${issues.join('\n  - ')}`);
  return s;
}

export const settings = loadSettings();
