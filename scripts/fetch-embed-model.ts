// 임베딩 모델 내려받기 (한 번만): node scripts/fetch-embed-model.ts — data/models/ 에 저장
import { embed } from '../server/pipeline/embed.ts';
process.env.EMBED_DOWNLOAD = '1';
process.env.EMBED = 'base';
const [v] = (await embed(['query: 위화도 회군'])) ?? [];
console.log(v ? `준비 완료 (벡터 ${v.length}차원)` : '실패');
