// Claude API 공통 호출부 — 구조화 출력(JSON 스키마) + 적응형 사고 + 시스템 프롬프트 캐시 + 비용 적립
import Anthropic from '@anthropic-ai/sdk';
import { env } from '../config.ts';
import { run } from '../db.ts';

// $/MTok — 입력 / 캐시쓰기 / 캐시읽기 / 출력
const RATES: Record<string, number[]> = {
  'claude-opus-5-5': [4, 5, 0.2, 20],
  'claude-opus-5': [5, 6.25, 0.5, 25],
  'claude-sonnet-5-5': [2, 2.5, 0.2, 10],
  'claude-haiku-5-5': [0.1, 0.125, 0.01, 0.5],
};
export function aiCost(model: string, u: any = {}): number {
  const [i, cw, cr, o] = RATES[model] || RATES['claude-opus-5-5'];
  return ((u.input_tokens || 0) * i + (u.cache_creation_input_tokens || 0) * cw + (u.cache_read_input_tokens || 0) * cr + (u.output_tokens || 0) * o) / 1e6;
}

let client: Anthropic | null = null;
const getClient = () => {
  const key = env.anthropicKey();
  if (!key) throw new Error('ANTHROPIC_API_KEY가 .env에 없습니다');
  return (client ??= new Anthropic({ apiKey: key, maxRetries: 6, logLevel: 'info' }));
};
// 프로젝트별 중단 신호 — '중지'를 누르면 응답을 기다리는 Claude 호출을 바로 끊는다
const aborts = new Map<number, AbortController>();
const abortOf = (pid: number) => { let a = aborts.get(pid); if (!a) aborts.set(pid, a = new AbortController()); return a; };
export const abortClaude = (pid: number) => abortOf(pid).abort();
export const resetClaudeAbort = (pid: number) => { aborts.delete(pid); };
let fallbacksSupported = process.env.CLAUDE_FALLBACKS !== '0';

export interface JsonCall {
  system: string;                                   // 고정 접두부 — 캐시됨
  content: Anthropic.ContentBlockParam[] | string;  // 요청마다 바뀌는 부분
  schema: Record<string, unknown>;
  effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  maxTokens?: number;
  usage: { projectId?: number; clipId?: number; purpose: string };
  history?: Anthropic.MessageParam[];               // 체크리스트 재시도용 이전 턴
}

export async function callJson<T>(c: JsonCall): Promise<{ data: T; raw: string; cost: number; messages: Anthropic.MessageParam[] }> {
  const model = env.anthropicModel();
  const messages: Anthropic.MessageParam[] = [...(c.history || []), ...(c.history?.length ? [] : [{ role: 'user' as const, content: c.content }])];
  const params: any = {
    model,
    max_tokens: c.maxTokens || 32000,
    thinking: { type: 'adaptive' },
    output_config: { effort: c.effort || 'high', format: { type: 'json_schema', schema: c.schema } },
    system: [{ type: 'text', text: c.system, cache_control: { type: 'ephemeral' } }],
    messages,
  };
  const opts = c.usage.projectId === undefined ? undefined : { signal: abortOf(c.usage.projectId).signal };
  let res: any;
  try {
    // 안전 분류기가 거절하면 서버가 다른 모델로 자동 재시도 (server-side fallback)
    res = fallbacksSupported
      ? await getClient().beta.messages.stream({ ...params, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' }, opts).finalMessage()
      : await getClient().messages.stream(params, opts).finalMessage();
  } catch (e) {
    if (fallbacksSupported && e instanceof Anthropic.BadRequestError && /fallback/i.test(e.message)) {
      fallbacksSupported = false;
      res = await getClient().messages.stream(params, opts).finalMessage();
    } else throw e;
  }
  const u = res.usage || {}; const cost = aiCost(res.model || model, u);
  run('INSERT INTO ai_usage (project_id, clip_id, purpose, model, in_tokens, cache_write, cache_read, out_tokens, cost_usd) VALUES (?,?,?,?,?,?,?,?,?)',
    c.usage.projectId ?? null, c.usage.clipId ?? null, c.usage.purpose, res.model || model,
    u.input_tokens || 0, u.cache_creation_input_tokens || 0, u.cache_read_input_tokens || 0, u.output_tokens || 0, cost);
  if (res.stop_reason === 'refusal') throw new Error(`Claude가 요청을 거절했습니다 (${res.stop_details?.category || '사유 미상'})`);
  if (res.stop_reason === 'max_tokens') throw new Error('Claude 응답이 max_tokens에서 잘렸습니다');
  const raw = res.content.filter((b: any) => b.type === 'text').map((b: any) => b.text).join('');
  let data: T;
  try { data = JSON.parse(raw); } catch { throw new Error('Claude 응답을 JSON으로 읽지 못했습니다'); }
  return { data, raw, cost, messages: [...messages, { role: 'assistant', content: raw }] };
}
