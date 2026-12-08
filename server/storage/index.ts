// 파일 저장소 — 업로드·산출물 파일을 DATA 폴더 아래에 두고, 경로 이탈을 막고, 내용 해시로 중복을 찾는다.
// 인터페이스(Storage)만 지키면 로컬 디스크 대신 S3 호환 저장소로 바꿔 끼울 수 있다.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DATA } from '../config.ts';

export interface StoredFile { path: string; sha256: string; size: number }
export interface Storage {
  save(dir: string, filename: string, data: Buffer): StoredFile;
  remove(file: string): void;
  removeDir(dir: string): void;
  exists(file: string): boolean;
  diskUsage(): number;
}

export function createLocalStorage(root: string): Storage {
  const resolveInside = (p: string) => {
    const abs = path.resolve(root, p);
    if (abs !== root && !abs.startsWith(root + path.sep)) throw new Error('저장소 밖의 경로입니다');
    return abs;
  };
  const walk = (dir: string): number => {
    let total = 0;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const f = path.join(dir, e.name);
      if (e.isDirectory()) total += walk(f); else if (e.isFile()) total += fs.statSync(f).size;
    }
    return total;
  };
  return {
    save(dir, filename, data) {
      const d = resolveInside(dir); fs.mkdirSync(d, { recursive: true });
      const dest = path.join(d, filename);
      fs.writeFileSync(dest, data);
      return { path: dest, sha256: createHash('sha256').update(data).digest('hex'), size: data.length };
    },
    remove(file) { try { fs.unlinkSync(resolveInside(path.relative(root, file))); } catch { /* 이미 없으면 무시 */ } },
    removeDir(dir) { fs.rmSync(resolveInside(dir), { recursive: true, force: true }); },
    exists: file => { try { return fs.existsSync(resolveInside(path.relative(root, file))); } catch { return false; } },
    diskUsage: () => fs.existsSync(root) ? walk(root) : 0,
  };
}

export const storage = createLocalStorage(DATA);

// 업로드 허용 형식 — 사진·동작 참고 영상·사료 텍스트
const ALLOWED = [/^image\/(png|jpe?g|webp|gif)$/, /^video\/(mp4|quicktime|webm)$/, /^text\/(plain|markdown)$/];
export const isAllowedUpload = (mime: string, filename: string) => {
  const m = mime || '';
  if (ALLOWED.some(rx => rx.test(m))) return true;
  return m === 'application/octet-stream' && /\.(png|jpe?g|webp|gif|mp4|mov|webm|txt|md)$/i.test(filename);
};
