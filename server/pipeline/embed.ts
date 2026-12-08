// 문장 → 의미 벡터. 로컬 모델 multilingual-e5-small (8bit) — 문장이 밖으로 나가지 않는다
//  - data/models/e5-history/ (우리 장면 문장으로 파인튜닝, knowledge/eval/finetune.py) 가 있으면 그것을, 없으면 원본(Xenova)을 쓴다
//  - EMBED=base 로 원본을 강제 (전후 비교용)
// 모델이 없으면 null 을 돌려주고 검색은 글자 겹침 방식으로 동작한다. 서버는 스스로 내려받지 않는다
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from '../config.ts';

export const EMBED_MODEL = 'Xenova/multilingual-e5-small';
const MODELS = path.join(ROOT, 'data/models');
const dirName = () => process.env.EMBED_DIR || 'e5-history';   // 다른 파인튜닝 결과와 비교할 때 바꾼다
const loading = new Map<string, Promise<any>>();

export const tuned = (): { min_score: number } | null =>
  process.env.EMBED !== 'base' && fs.existsSync(path.join(MODELS, dirName(), 'meta.json')) ? JSON.parse(fs.readFileSync(path.join(MODELS, dirName(), 'meta.json'), 'utf8')) : null;
export const modelName = () => tuned() ? dirName() : EMBED_MODEL;

async function load(name: string) {
  const { pipeline, env } = await import('@huggingface/transformers');
  env.cacheDir = MODELS;
  env.localModelPath = MODELS;
  env.allowRemoteModels = process.env.EMBED_DOWNLOAD === '1';
  return pipeline('feature-extraction', name, { dtype: 'q8' });
}

export async function embed(texts: string[]): Promise<number[][] | null> {
  if (process.env.RAG === 'lexical') return null;
  const name = modelName();
  try {
    if (!loading.has(name)) loading.set(name, load(name));
    const extract = await loading.get(name)!;
    return (await extract(texts, { pooling: 'mean', normalize: true })).tolist();
  } catch (e: any) {
    console.warn(`[rag] 임베딩 모델을 쓸 수 없어 글자 겹침 검색을 씁니다: ${e.message}`);
    loading.delete(name);
    return null;
  }
}
