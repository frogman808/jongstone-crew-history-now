// 요청 본문 검증 — 외부 라이브러리 없이 쓰는 작은 스키마. 검증을 통과한 값만 핸들러에 전달한다(문자열은 공백 정리, 알 수 없는 필드는 제거).
import { badRequest } from './errors.ts';

export type Schema =
  | { type: 'string'; min?: number; max?: number; enum?: readonly string[]; pattern?: RegExp; format?: 'email'; optional?: boolean; nullable?: boolean; keepSpace?: boolean }
  | { type: 'number' | 'integer'; min?: number; max?: number; optional?: boolean; nullable?: boolean }
  | { type: 'boolean'; optional?: boolean; nullable?: boolean }
  | { type: 'array'; items: Schema; max?: number; optional?: boolean }
  | { type: 'object'; props: Record<string, Schema>; optional?: boolean; passthrough?: boolean }
  | { type: 'any'; optional?: boolean };

type Opt = { optional?: boolean; nullable?: boolean };
type NumOpts = Opt & { min?: number; max?: number };
export const S = {
  str: (o: Omit<Extract<Schema, { type: 'string' }>, 'type'> = {}): Schema => ({ type: 'string', ...o }),
  int: (o: NumOpts = {}): Schema => ({ type: 'integer', ...o }),
  num: (o: NumOpts = {}): Schema => ({ type: 'number', ...o }),
  bool: (o: Opt = {}): Schema => ({ type: 'boolean', ...o }),
  arr: (items: Schema, o: { max?: number; optional?: boolean } = {}): Schema => ({ type: 'array', items, ...o }),
  obj: (props: Record<string, Schema>, o: { optional?: boolean; passthrough?: boolean } = {}): Schema => ({ type: 'object', props, ...o }),
  any: (o: { optional?: boolean } = {}): Schema => ({ type: 'any', ...o }),
};

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function check(s: Schema, v: unknown, path: string, errs: string[]): unknown {
  if (v === undefined) { if (!(s as any).optional) errs.push(`${path}: 필수 항목입니다`); return undefined; }
  if (v === null) { if ((s as any).nullable) return null; if ((s as any).optional) return undefined; errs.push(`${path}: 값이 비어 있습니다`); return undefined; }
  switch (s.type) {
    case 'any': return v;
    case 'string': {
      if (typeof v !== 'string') { errs.push(`${path}: 문자열이어야 합니다`); return undefined; }
      const t = s.keepSpace ? v : v.trim();
      if (s.min !== undefined && t.length < s.min) errs.push(`${path}: ${s.min}자 이상이어야 합니다`);
      if (s.max !== undefined && t.length > s.max) errs.push(`${path}: ${s.max}자 이하여야 합니다`);
      if (s.enum && !s.enum.includes(t)) errs.push(`${path}: ${s.enum.join(' | ')} 중 하나여야 합니다`);
      if (s.pattern && !s.pattern.test(t)) errs.push(`${path}: 형식이 올바르지 않습니다`);
      if (s.format === 'email' && !EMAIL.test(t)) errs.push(`${path}: 이메일 형식이 아닙니다`);
      return t;
    }
    case 'number': case 'integer': {
      const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
      if (typeof n !== 'number' || !Number.isFinite(n)) { errs.push(`${path}: 숫자여야 합니다`); return undefined; }
      if (s.type === 'integer' && !Number.isInteger(n)) errs.push(`${path}: 정수여야 합니다`);
      if (s.min !== undefined && n < s.min) errs.push(`${path}: ${s.min} 이상이어야 합니다`);
      if (s.max !== undefined && n > s.max) errs.push(`${path}: ${s.max} 이하여야 합니다`);
      return n;
    }
    case 'boolean': if (typeof v !== 'boolean') { errs.push(`${path}: true/false여야 합니다`); return undefined; } return v;
    case 'array': {
      if (!Array.isArray(v)) { errs.push(`${path}: 배열이어야 합니다`); return undefined; }
      if (s.max !== undefined && v.length > s.max) errs.push(`${path}: 항목은 ${s.max}개 이하여야 합니다`);
      return v.map((x, i) => check(s.items, x, `${path}[${i}]`, errs));
    }
    case 'object': {
      if (typeof v !== 'object' || Array.isArray(v)) { errs.push(`${path}: 객체여야 합니다`); return undefined; }
      const out: Record<string, unknown> = s.passthrough ? { ...(v as object) } : {};
      for (const [k, sub] of Object.entries(s.props)) { const r = check(sub, (v as any)[k], `${path}.${k}`, errs); if (r !== undefined) out[k] = r; }
      return out;
    }
  }
}

export function validate<T = any>(schema: Schema, value: unknown, root = 'body'): { ok: true; value: T } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  const v = check(schema, value ?? (schema.type === 'object' ? {} : undefined), root, errors);
  return errors.length ? { ok: false, errors } : { ok: true, value: v as T };
}

export function parseOrThrow<T = any>(schema: Schema, value: unknown, root = 'body'): T {
  const r = validate<T>(schema, value, root);
  if (!r.ok) throw badRequest(r.errors[0], { errors: r.errors });
  return r.value;
}
