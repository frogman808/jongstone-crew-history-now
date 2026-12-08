// 필요한 이미지 요청 — 기획이 끝나면 AI가 "이 장면엔 이런 이미지가 필요해요"를 씬별로 적고, 사용자가 올리거나 건너뛸 때까지 기다린다
import { ROLES } from '../config.ts';

export interface Need { id: string; role: string; label: string; why: string; required: boolean; asset_id: number | null; skipped: boolean }
export interface RawNeed { role?: string; label?: string; why?: string; required?: boolean }

export class PauseForAssets extends Error { constructor() { super('필요한 이미지를 기다리는 중'); this.name = 'PauseForAssets'; } }

export const MAX_NEEDS_PER_SCENE = 4;
export function parseNeeds(json: string | null | undefined): Need[] {
  try { const v = JSON.parse(json || '[]'); return Array.isArray(v) ? v : []; } catch { return []; }
}

// 기획이 준 요청을 정리 — 역할 검사·중복 제거·개수 제한·번호 매기기
export function normalizeNeeds(raw: RawNeed[] | undefined | null, keep: Need[] = []): Need[] {
  const seen = new Set<string>();
  const out: Need[] = [];
  for (const r of raw || []) {
    const label = (r.label || '').trim().slice(0, 80);
    const role = ROLES.includes(r.role as any) ? r.role! : 'other';
    if (!label || seen.has(`${role}|${label}`)) continue;
    seen.add(`${role}|${label}`);
    const prev = keep.find(k => k.role === role && k.label === label);
    out.push({ id: `n${out.length + 1}`, role, label, why: (r.why || '').trim().slice(0, 160), required: !!r.required, asset_id: prev?.asset_id ?? null, skipped: prev?.skipped ?? false });
    if (out.length >= MAX_NEEDS_PER_SCENE) break;
  }
  return out;
}

// 아직 이미지를 받지 못했고 건너뛰지도 않은 요청 — 하나라도 있으면 생성을 시작하지 않는다
export function pendingNeeds(scenes: { id: number; ord: number; title: string; needs_json: string }[]) {
  return scenes.flatMap(s => parseNeeds(s.needs_json).filter(n => n.asset_id == null && !n.skipped).map(need => ({ scene_id: s.id, ord: s.ord, title: s.title, need })));
}
