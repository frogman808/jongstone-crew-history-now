// 같은 장면을 RAG 없이 / RAG 로 한 번씩 프롬프트 생성해 비교한다 (영상은 만들지 않는다. Claude API 비용 발생)
//   DATA_DIR=/tmp/rag-compare node --env-file=.env knowledge/eval/compare.ts <결과 폴더>
import fs from 'node:fs';
import path from 'node:path';
const { insert, q } = await import('../../server/db.ts');
const { promptRequest, writePromptWithClaude } = await import('../../server/pipeline/prompt.ts');
if (!process.env.DATA_DIR) throw new Error('실제 DB를 건드리지 않게 DATA_DIR 을 지정하세요');

const SCENES = [
  ['위화도 회군', '장마로 불어난 압록강 앞에서 이성계가 말머리를 돌리고 대군이 뒤따른다.', '비 오는 강가에서 결단하는 순간을 긴장감 있게.', '1388년 이성계는 위화도에서 군사를 돌렸다.'],
  ['조선 건국', '궁궐에서 새 임금이 옥좌에 오르고 신하들이 절한다.', '장중한 즉위식으로.', '1392년 이성계는 새 왕조의 임금이 되었다.'],
  ['거사 모의', '몇 사람이 방에 모여 앉아 다음 일을 의논한다.', '밤의 비밀스러운 모임 분위기로.', '뜻을 같이한 이들이 은밀히 모였다.'],
  ['유배길', '선비가 짐을 메고 집 대문을 나서 시골길을 간다.', '쓸쓸하게 떠나는 느낌.', '그는 관직을 잃고 먼 섬으로 향했다.'],
  ['장터의 하루', '장터에서 상인과 손님이 물건을 흥정한다.', '평화롭고 활기찬 분위기.', '시장에는 사람들의 발길이 끊이지 않았다.'],
];

const run = async ([title, visual, notes, text]: string[], i: number) => {
  const pid = insert('projects', { title, topic: title, source_text: text, notes, style: 'real', aspect: '16:9', target_sec: 60, gen_mode: 'full' });
  const sid = insert('scenes', { project_id: pid, ord: 1, title, visual, speaker: '내레이터', mode: 'narration', text });
  const cid = insert('clips', { project_id: pid, scene_id: sid, seq: 1, text, duration_ms: 8000 });
  const args = [q.project(pid)!, q.scene(sid)!, q.clip(cid)!, []] as const;
  process.env.RAG = 'on';
  const used = (await promptRequest(...args)).hits.map(h => ({ name: h.name, source: h.source_type, note: h.note }));
  const on = await writePromptWithClaude(...args);
  return { i, title, visual, notes, text, used, on };
};
const off = async (r: Awaited<ReturnType<typeof run>>) => {
  const pid = insert('projects', { title: r.title, topic: r.title, source_text: r.text, notes: r.notes, style: 'real', aspect: '16:9', target_sec: 60, gen_mode: 'full' });
  const sid = insert('scenes', { project_id: pid, ord: 1, title: r.title, visual: r.visual, speaker: '내레이터', mode: 'narration', text: r.text });
  const cid = insert('clips', { project_id: pid, scene_id: sid, seq: 1, text: r.text, duration_ms: 8000 });
  return writePromptWithClaude(q.project(pid)!, q.scene(sid)!, q.clip(cid)!, []);
};

// RAG 설정이 환경변수라 두 묶음을 나눠 돌린다
const withRag = await Promise.all(SCENES.map(run));
process.env.RAG = 'off';
const without = await Promise.all(withRag.map(off));
const out = process.argv[2];
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, 'result.json'), JSON.stringify(withRag.map((r, i) => ({ ...r, off: without[i] })), null, 1));
console.log('비용 $' + [...withRag.map(r => r.on.cost), ...without.map(w => w.cost)].reduce((a, b) => a + b, 0).toFixed(2));
for (const [i, r] of withRag.entries()) console.log(r.title, '| 노트:', r.used.map(u => u.name).join(', '), '| 길이 off', without[i].prompt_text.length, 'on', r.on.prompt_text.length, '| 검사 위반 off', without[i].issues.length, 'on', r.on.issues.length);
