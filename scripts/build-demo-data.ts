// 데모 빌드용 샘플 데이터 추출 — 실제 DB의 완료된 프로젝트를 읽어 web/src/demo/fixtures.json 과 web/public/demo/media 를 만든다.
// 사용: node scripts/build-demo-data.ts   (.env 를 읽지 않아 외부 API 키 없이 동작)
import fs from 'node:fs';
import path from 'node:path';
import { projectView } from '../server/modules/projects/projectView.ts';
import { q, all } from '../server/db.ts';
import { STYLES } from '../server/pipeline/styles.ts';
import { listMgStyles } from '../server/pipeline/lemo/catalog.ts';
import { listVoices } from '../server/pipeline/tts.ts';
import { charVoiceList } from '../server/pipeline/voices.ts';
import { GEN_MODES, ROLES, ROLE_KO } from '../server/config.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const MEDIA = path.join(ROOT, 'web/public/demo/media');
fs.rmSync(MEDIA, { recursive: true, force: true }); fs.mkdirSync(MEDIA, { recursive: true });
const copy = (src: string | null | undefined, name: string) => {
  if (!src || !fs.existsSync(src)) return null;
  fs.copyFileSync(src, path.join(MEDIA, name)); return `/demo/media/${name}`;
};

const views: any[] = [];
for (const p of q.projects().filter(x => x.status === 'done').reverse()) {
  const v: any = projectView(p.id);
  const raw = all<any>('SELECT id, video_path, tts_path FROM clips WHERE project_id=?', p.id);
  v.clips = v.clips.map((c: any) => {
    const r = raw.find(x => x.id === c.id);
    return { ...c, busy: false, video_url: copy(r?.video_path, `p${p.id}_clip${c.id}.mp4`), tts_url: copy(r?.tts_path, `p${p.id}_clip${c.id}.mp3`) };
  });
  const exp = (p as any).export_path as string | null;
  v.project = { ...v.project, running: false, user_id: undefined, export_url: copy(exp, `p${p.id}_final.mp4`) };
  v.outputDir = '(데모)'; v.render = null; v.assets = [];
  views.push(v);
  console.log(p.id, p.title, 'clips', v.clips.length, 'export', !!v.project.export_url);
}
const meta = {
  styles: Object.values(STYLES).map(({ id, name, desc }) => ({ id, name, desc })),
  mgStyles: listMgStyles(),
  roles: ROLES.map(r => ({ id: r, name: ROLE_KO[r] })), voices: await listVoices(), charVoices: charVoiceList(),
  modes: [{ id: 'full', name: '실제 생성', desc: 'Claude + ElevenLabs + Runway 영상 (크레딧 사용)' }].filter(m => (GEN_MODES as readonly string[]).includes(m.id)),
};
fs.writeFileSync(path.join(ROOT, 'web/src/demo/fixtures.json'), JSON.stringify({ views, meta }).replaceAll(ROOT + path.sep, ''));   // 공개 데모에 로컬 경로가 남지 않게
console.log('mgStyles', meta.mgStyles.length, 'voices', meta.voices.length, 'modes', meta.modes.length);
