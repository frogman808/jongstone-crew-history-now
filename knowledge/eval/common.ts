import fs from 'node:fs';
import path from 'node:path';
import { loadPatterns, rank, type Adapter } from '../../server/pipeline/rag.ts';

export const patterns = loadPatterns().filter(p => p.source_type === 'own');   // 우리 패턴만 놓고 잴 때와 어댑터 학습에 쓴다
export const everyPattern = loadPatterns();
export const read = (name: 'train' | 'test' | 'test_hf' | 'holdout'): { query: string; expect: string }[] => JSON.parse(fs.readFileSync(path.join(import.meta.dirname, name + '.json'), 'utf8'));

/** 정답 패턴이 같은 카테고리 안에서 1위인가(실제 선택 방식), 전체에서 3위 안인가 */
export async function score(rows: { query: string; expect: string }[], adapter: Adapter | null, pool = patterns) {
  let first = 0, top3 = 0, semantic = true; const misses: string[] = [];
  for (const { query, expect } of rows) {
    const ranked = await rank(query, pool, adapter);
    semantic &&= ranked[0].semantic;
    const category = pool.find(p => p.id === expect)!.category;
    const best = ranked.find(h => h.category === category)!.id;
    if (best === expect) first++; else misses.push(`${query} → ${best} (정답 ${expect})`);
    if (ranked.slice(0, 3).some(h => h.id === expect)) top3++;
  }
  return { first, top3, n: rows.length, semantic, misses };
}
export const show = (name: string, r: Awaited<ReturnType<typeof score>>) =>
  console.log(`${name.padEnd(14)} 카테고리 1위 ${r.first}/${r.n} (${(r.first / r.n * 100).toFixed(0)}%) · 전체 3위 안 ${r.top3}/${r.n} (${(r.top3 / r.n * 100).toFixed(0)}%)`);
