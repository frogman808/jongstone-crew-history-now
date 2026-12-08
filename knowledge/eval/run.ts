// 검색 평가: npm run eval — 학습에 쓰지 않은 test.json 으로 방식별로 비교한다
import { loadAdapter, retrieve } from '../../server/pipeline/rag.ts';
import { tuned } from '../../server/pipeline/embed.ts';
import { read, score, show, patterns, everyPattern } from './common.ts';

const rows = read('test');
console.log(`패턴 ${patterns.length}개 · 시험 문장 ${rows.length}개\n`);
process.env.RAG = 'lexical';
show('글자 겹침', await score(rows, null));
delete process.env.RAG;
process.env.EMBED = 'base';
const base = await score(rows, null);
if (!base.semantic) throw new Error('임베딩 모델이 없습니다: node scripts/fetch-embed-model.ts');
show('원본 임베딩', base);
const adapter = loadAdapter();
if (adapter) show('원본+어댑터', await score(rows, adapter));
delete process.env.EMBED;
if (tuned()) show('파인튜닝', await score(rows, null));

// 지금 서버가 쓰는 설정으로: 점수 기준·충돌 제외까지 거친 실제 선택에 정답이 들어가는가
console.log(`\n적용 중: ${tuned() ? '파인튜닝 모델' : adapter ? '원본+어댑터' : '원본 임베딩'}`);
let used = 0;
for (const { query, expect } of rows) used += +(await retrieve(query, '실사', patterns)).some(h => h.id === expect);
console.log(`실제 선택에 정답 포함 ${used}/${rows.length} (${(used / rows.length * 100).toFixed(0)}%)`);
console.log('\n놓친 문장'); for (const m of (await score(rows, loadAdapter())).misses) console.log(' -', m);

// 실제 검색 대상 전체(우리 + Higgsfield 참고)로 비교
const all = [...rows, ...read('test_hf')];
console.log(`\n── 패턴 ${everyPattern.length}개 전체 · 시험 문장 ${all.length}개`);
process.env.EMBED = 'base';
show('원본 임베딩', await score(all, null, everyPattern));
delete process.env.EMBED;
for (const [dir, name] of [['e5-history-own', '우리 자료만'], ['e5-history', 'Higgsfield 포함']]) {
  process.env.EMBED_DIR = dir;
  if (tuned()) show(name, await score(all, null, everyPattern));
}
delete process.env.EMBED_DIR;

// 지금 서버 설정: 점수를 설명 한 줄로만 매길 때와 예시 장면 문장까지 볼 때
console.log('\n── 지금 모델 · 설명만 vs 예문 방식 (카테고리 1위)');
for (const [name, set] of [['시험 문장', all], ['검증 문장', read('holdout')]] as const) {
  process.env.RAG_EXAMPLES = 'off';
  show(`${name} 설명만`, await score(set, null, everyPattern));
  delete process.env.RAG_EXAMPLES;
  show(`${name} 예문`, await score(set, null, everyPattern));
}
