// 어댑터 학습: npm run tune — 임베딩 모델은 그대로 두고, 검색어 벡터를 옮기는 작은 행렬(U·Vᵀ)만 학습한다
// 학습 자료는 우리가 만든 패턴(source_type: own)과 train.json 뿐이다. Higgsfield 자료는 승인 조건상 학습에 쓰지 않는다
import fs from 'node:fs';
import path from 'node:path';
import { embed } from '../../server/pipeline/embed.ts';
import { adapt, dot, normalize, patternText, type Adapter } from '../../server/pipeline/rag.ts';
import { read, score, show, patterns } from './common.ts';

const RANK = 16, TEMP = 0.05;
// 학습 세기 후보 — 교차검증 점수가 가장 높은 것을 고른다
const GRID = [10, 30].flatMap(epochs => [0.0002, 0.0005, 0.001].flatMap(lr => [0.02, 0.2].map(decay => ({ epochs, lr, decay }))));
let seed = 7; const rand = () => (seed = (seed * 48271) % 2147483647) / 2147483647;   // 같은 결과가 나오도록 고정

process.env.EMBED = 'base';
const rows = read('train').filter(r => patterns.some(p => p.id === r.expect));
const docs = (await embed(patterns.map(p => 'passage: ' + patternText(p))))!;
const qs = (await embed(rows.map(r => 'query: ' + r.query)))!;
const dim = docs[0].length;

function train(idx: number[], { epochs, lr, decay }: typeof GRID[number]): Adapter {
  seed = 7;
  const u = Array.from({ length: RANK }, () => new Array<number>(dim).fill(0));
  const v = Array.from({ length: RANK }, () => normalize(Array.from({ length: dim }, () => rand() - 0.5)));
  const state = [...u, ...v].map(() => ({ m: new Array<number>(dim).fill(0), s: new Array<number>(dim).fill(0) }));
  let step = 0;
  for (let e = 0; e < epochs; e++) {
    for (const i of [...idx].sort(() => rand() - 0.5)) {
      const q = qs[i], target = patterns.findIndex(p => p.id === rows[i].expect);
      // 실제 선택이 카테고리 안에서 이뤄지므로 같은 카테고리끼리만 비교한다
      const group = patterns.map((p, j) => ({ p, j })).filter(x => x.p.category === patterns[target].category).map(x => x.j);
      const h = v.map(col => dot(col, q));
      const raw = q.map((x, d) => x + h.reduce((s, hk, k) => s + u[k][d] * hk, 0));
      const len = Math.hypot(...raw), qn = raw.map(x => x / len);
      const logits = group.map(j => dot(qn, docs[j]) / TEMP), top = Math.max(...logits);
      const exp = logits.map(l => Math.exp(l - top)), sum = exp.reduce((a, b) => a + b, 0);
      const g = new Array<number>(dim).fill(0);
      group.forEach((j, n) => { const w = (exp[n] / sum - (j === target ? 1 : 0)) / TEMP; for (let d = 0; d < dim; d++) g[d] += w * docs[j][d]; });
      const along = dot(g, qn), back = g.map((x, d) => (x - along * qn[d]) / len);
      const gu = u.map((_, k) => back.map(x => x * h[k]));
      const gv = v.map((_, k) => { const c = dot(u[k], back); return q.map(x => x * c); });
      step++;
      [...u, ...v].forEach((w, k) => {
        const grad = k < RANK ? gu[k] : gv[k - RANK], { m, s } = state[k];
        for (let d = 0; d < dim; d++) {
          m[d] = 0.9 * m[d] + 0.1 * grad[d]; s[d] = 0.999 * s[d] + 0.001 * grad[d] ** 2;
          w[d] -= lr * ((m[d] / (1 - 0.9 ** step)) / (Math.sqrt(s[d] / (1 - 0.999 ** step)) + 1e-8) + decay * w[d]);
        }
      });
    }
  }
  return { u, v };
}

// 과적합을 막으려고 train 을 6묶음으로 나눠 교차검증한다 (test.json 은 보지 않는다)
const correct = (i: number, q: number[]) => {
  const target = rows[i].expect, category = patterns.find(p => p.id === target)!.category;
  return +(patterns.map((p, j) => ({ p, s: dot(q, docs[j]) })).filter(x => x.p.category === category).sort((x, y) => y.s - x.s)[0].p.id === target);
};
const before = rows.reduce((n, _, i) => n + correct(i, qs[i]), 0);
let best = { score: -1, config: GRID[0] };
for (const config of GRID) {
  let score = 0;
  for (let f = 0; f < 6; f++) {
    const a = train(rows.map((_, i) => i).filter(i => i % 6 !== f), config);
    for (let i = f; i < rows.length; i += 6) score += correct(i, adapt(qs[i], a));
  }
  if (score > best.score) best = { score, config };
}
console.log(`교차검증 (train ${rows.length}문장): 튜닝 전 ${before} → 튜닝 후 최고 ${best.score}`, best.config);
if (best.score <= before) { console.log('나아지지 않아 어댑터를 저장하지 않습니다'); process.exit(0); }

const adapter = train(rows.map((_, i) => i), best.config);
const round = (m: number[][]) => m.map(r => r.map(x => +x.toFixed(6)));
fs.writeFileSync(path.join(import.meta.dirname, '..', 'adapter.json'), JSON.stringify({ u: round(adapter.u), v: round(adapter.v) }));
show('학습 문장', await score(rows, adapter));
console.log('저장: knowledge/adapter.json');
