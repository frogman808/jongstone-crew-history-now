// 마이그레이션 실행기 — 적용 이력은 schema_migrations에 남기고, 각 마이그레이션은 한 트랜잭션으로 적용한다.
import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS, type Migration } from './migrations.ts';

const checksum = (m: Migration) => createHash('sha256').update(m.sql).digest('hex').slice(0, 16);

export interface MigrationStatus { id: number; name: string; applied: boolean; appliedAt: string | null; drift: boolean }

function ensureTable(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    id INTEGER PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL, applied_at TEXT DEFAULT (datetime('now'))
  )`);
}

export function migrationStatus(db: DatabaseSync, list: Migration[] = MIGRATIONS): MigrationStatus[] {
  ensureTable(db);
  const rows = db.prepare('SELECT id, checksum, applied_at FROM schema_migrations').all() as unknown as { id: number; checksum: string; applied_at: string }[];
  const done = new Map(rows.map(r => [r.id, r]));
  return list.map(m => {
    const r = done.get(m.id);
    return { id: m.id, name: m.name, applied: !!r, appliedAt: r?.applied_at ?? null, drift: !!r && r.checksum !== checksum(m) };
  });
}

// 적용한 마이그레이션 번호 목록을 돌려준다 (이미 최신이면 빈 배열)
export function migrate(db: DatabaseSync, list: Migration[] = MIGRATIONS): number[] {
  ensureTable(db);
  const ids = list.map(m => m.id);
  if (new Set(ids).size !== ids.length || ids.some((id, i) => i > 0 && id <= ids[i - 1])) throw new Error('마이그레이션 번호는 중복 없이 오름차순이어야 합니다');
  const done = new Set((db.prepare('SELECT id FROM schema_migrations').all() as unknown as { id: number }[]).map(r => r.id));
  const applied: number[] = [];
  for (const m of list) {
    if (done.has(m.id)) continue;
    db.exec('BEGIN');
    try {
      db.exec(m.sql);
      db.prepare('INSERT INTO schema_migrations (id, name, checksum) VALUES (?,?,?)').run(m.id, m.name, checksum(m));
      db.exec('COMMIT');
    } catch (e: any) {
      db.exec('ROLLBACK');
      throw new Error(`마이그레이션 ${m.id}(${m.name}) 실패: ${e.message}`);
    }
    applied.push(m.id);
  }
  return applied;
}
