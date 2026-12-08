// 지식베이스 형식 검사: node knowledge/check.mjs
import fs from 'node:fs';
import path from 'node:path';
const root = import.meta.dirname;
const front = f => Object.fromEntries((/^---\n([\s\S]*?)\n---/.exec(fs.readFileSync(f, 'utf8'))?.[1] ?? '').split('\n').filter(Boolean).map(l => { const i = l.indexOf(':'); return [l.slice(0, i), l.slice(i + 1).trim()]; }));
const files = d => fs.existsSync(d) ? fs.readdirSync(d, { recursive: true }).filter(f => f.endsWith('.md') && !path.basename(f).startsWith('_')).map(f => path.join(d, f)) : [];
const errors = [], ids = new Set(), count = {};
const patterns = files(path.join(root, 'patterns')).map(f => [f, front(f)]);
for (const [f, m] of patterns) {
  for (const k of ['id', 'category', 'name', 'when_to_use', 'snippet', 'source_type', 'source_ref', 'split']) if (!m[k]) errors.push(`${f}: ${k} 없음`);
  if (ids.has(m.id)) errors.push(`${f}: id 중복`);
  ids.add(m.id); count[m.category] = (count[m.category] || 0) + 1;
}
for (const [f, m] of patterns) for (const id of JSON.parse(m.avoid_with || '[]')) if (!ids.has(id)) errors.push(`${f}: avoid_with에 없는 id ${id}`);
const sources = files(path.join(root, 'sources', 'higgsfield'));
if (sources.length > 60) errors.push(`Higgsfield 원자료 ${sources.length}개: 승인 범위 60개 초과`);
for (const f of sources) { const m = front(f); for (const k of ['url', 'creator']) if (!m[k]) errors.push(`${f}: ${k} 없음`); }
console.log(`패턴 ${patterns.length}개`, count, `· 원자료 ${sources.length}/60`);
if (errors.length) { console.error(errors.join('\n')); process.exit(1); }
console.log('형식 검사 통과');
