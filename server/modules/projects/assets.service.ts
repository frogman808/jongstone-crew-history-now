// 자료(사진·참고 영상·사료 텍스트) 업로드 — 형식·크기 검사, 내용 해시로 중복 건너뛰기
import { ROLES, type Role } from '../../config.ts';
import { q, insert } from '../../db.ts';
import { badRequest, payloadTooLarge } from '../../core/errors.ts';
import { isAllowedUpload, storage } from '../../storage/index.ts';

const MAX_FILES_PER_REQUEST = 40, MAX_ASSETS_PER_PROJECT = 120;
export const safeName = (n: string) => `${Date.now()}_${Math.random().toString(36).slice(2, 6)}_${n.replace(/[^\w.\-가-힣]/g, '_').slice(-80)}`;

export async function saveUploads(pid: number, form: FormData, maxMb: number) {
  const files = form.getAll('files').filter((f): f is File => typeof f !== 'string');
  const roles = form.getAll('roles').map(String), notes = form.getAll('notes').map(String);
  if (!files.length) throw badRequest('파일이 없습니다');
  if (files.length > MAX_FILES_PER_REQUEST) throw badRequest(`한 번에 ${MAX_FILES_PER_REQUEST}개까지 올릴 수 있습니다`);
  const existing = q.assets(pid);
  if (existing.length + files.length > MAX_ASSETS_PER_PROJECT) throw badRequest(`프로젝트당 자료는 ${MAX_ASSETS_PER_PROJECT}개까지입니다`);
  const known = new Map<string, number>(existing.filter(a => a.sha256).map(a => [a.sha256!, a.id]));
  const out = { saved: 0, duplicates: 0, ids: [] as number[] };
  for (const [i, f] of files.entries()) {
    if (f.size > maxMb * 1024 * 1024) throw payloadTooLarge(`${f.name}: ${maxMb}MB를 넘습니다`);
    if (!isAllowedUpload(f.type, f.name)) throw badRequest(`${f.name}: 지원하지 않는 형식입니다 (사진·영상·텍스트만)`);
    const stored = storage.save(`assets/${pid}`, safeName(f.name), Buffer.from(await f.arrayBuffer()));
    if (known.has(stored.sha256)) { storage.remove(stored.path); out.duplicates++; out.ids.push(known.get(stored.sha256)!); continue; }   // 같은 파일은 한 번만
    const aid = insert('assets', { project_id: pid, role: ROLES.includes(roles[i] as Role) ? roles[i] : 'other', path: stored.path, filename: f.name, mime: f.type || 'application/octet-stream', note: (notes[i] || '').slice(0, 300), sha256: stored.sha256, size_bytes: stored.size });
    known.set(stored.sha256, aid); out.ids.push(aid);
    out.saved++;
  }
  return out;
}
