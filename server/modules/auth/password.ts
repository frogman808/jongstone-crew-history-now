// 비밀번호 해시 — scrypt(메모리 하드) + 사용자별 솔트. 저장 형식: scrypt$N$r$p$솔트$해시
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

const N = 16384, R = 8, P = 1, KEYLEN = 64;
const derive = (pw: string, salt: Buffer, n: number, r: number, p: number) =>
  new Promise<Buffer>((res, rej) => scrypt(pw, salt, KEYLEN, { N: n, r, p, maxmem: 64 * 1024 * 1024 }, (e, k) => e ? rej(e) : res(k)));

export async function hashPassword(pw: string): Promise<string> {
  const salt = randomBytes(16);
  return `scrypt$${N}$${R}$${P}$${salt.toString('base64')}$${(await derive(pw, salt, N, R, P)).toString('base64')}`;
}

export async function verifyPassword(pw: string, stored: string): Promise<boolean> {
  const [alg, n, r, p, salt, hash] = stored.split('$');
  if (alg !== 'scrypt' || !salt || !hash) return false;
  const expected = Buffer.from(hash, 'base64');
  const actual = await derive(pw, Buffer.from(salt, 'base64'), +n, +r, +p);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

// 8자 이상, 글자와 숫자를 모두 포함
export function passwordProblem(pw: string): string | null {
  if (pw.length < 8) return '비밀번호는 8자 이상이어야 합니다';
  if (pw.length > 128) return '비밀번호는 128자 이하여야 합니다';
  if (!/[A-Za-z가-힣]/.test(pw) || !/\d/.test(pw)) return '비밀번호에 글자와 숫자를 모두 넣어 주세요';
  return null;
}
