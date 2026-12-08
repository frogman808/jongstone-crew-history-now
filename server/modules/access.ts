// 접근 제어 — 프로젝트는 만든 사람과 관리자만 볼 수 있다. 씬·클립·자료도 소속 프로젝트의 주인만 다룬다.
import { q, type Project } from '../db.ts';
import type { ResourceKind } from '../core/http.ts';
import type { User } from '../db/users.ts';
import { notFound } from '../core/errors.ts';

export function projectIdOf(kind: ResourceKind, id: number): number | undefined {
  switch (kind) {
    case 'project': return q.project(id)?.id;
    case 'scene': return q.scene(id)?.project_id;
    case 'clip': return q.clip(id)?.project_id;
    case 'asset': return q.asset(id)?.project_id;
  }
}

// 남의 프로젝트는 "없는 것"으로 응답해 존재 여부도 알리지 않는다
export function assertProjectAccess(user: User | null, authRequired: boolean, projectId: number): Project {
  const p = q.project(projectId);
  if (!p) throw notFound('프로젝트를 찾을 수 없습니다');
  if (authRequired && (!user || (user.role !== 'admin' && p.user_id !== user.id))) throw notFound('프로젝트를 찾을 수 없습니다');
  return p;
}

export function authorizeResource(user: User | null, authRequired: boolean, kind: ResourceKind, id: number): Project {
  const pid = projectIdOf(kind, id);
  if (pid === undefined) throw notFound(kind === 'project' ? '프로젝트를 찾을 수 없습니다' : '대상을 찾을 수 없습니다');
  return assertProjectAccess(user, authRequired, pid);
}
