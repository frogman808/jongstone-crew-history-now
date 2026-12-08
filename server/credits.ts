// API 잔여 크레딧 트래킹 — ElevenLabs(구독 조회), Runway(조직 조회), Claude(호출별 토큰 비용 적립 → 충전액에서 역산)
import { env } from './config.ts';
import { q } from './db.ts';
import { runwayOrg } from './pipeline/video.ts';

let cache: { at: number; data: any } | null = null;
export async function credits(force = false) {
  if (!force && cache && Date.now() - cache.at < 60_000) return cache.data;
  const out: any = { keys: { anthropic: !!env.anthropicKey(), elevenlabs: !!env.elevenKey(), runway: !!env.runwayKey() } };
  const { spent, calls } = q.aiSpent();
  const budget = env.anthropicBudget();
  out.claude = { model: env.anthropicModel(), spent: +spent.toFixed(4), calls, budget, remaining: budget ? +(budget - spent).toFixed(2) : null };
  await Promise.all([
    (async () => {
      if (!env.elevenKey()) return;
      try {
        const d: any = await (await fetch('https://api.elevenlabs.io/v1/user/subscription', { headers: { 'xi-api-key': env.elevenKey() } })).json();
        out.elevenlabs = { tier: d.tier, used: d.character_count, limit: d.character_limit, remaining: d.character_limit - d.character_count };
      } catch (e: any) { out.elevenlabs = { error: e.message }; }
    })(),
    (async () => {
      if (!env.runwayKey()) return;
      try {
        const d = await runwayOrg(); const m = d.tier?.models?.[env.runwayModel()];
        out.runway = { credits: d.creditBalance, concurrent: m?.maxConcurrentGenerations, daily: m?.maxDailyGenerations, usedToday: d.usage?.models?.[env.runwayModel()]?.dailyGenerations };
      } catch (e: any) { out.runway = { error: e.message }; }
    })(),
  ]);
  cache = { at: Date.now(), data: out };
  return out;
}
