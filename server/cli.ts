// 운영 도구 — 마이그레이션·계정·백업을 서버를 띄우지 않고 실행한다
//   node server/cli.ts migrate | migrate:status | user:create <email> <password> [admin|user] | user:list | db:backup <파일>
import path from 'node:path';
import { db } from './db.ts';
import { migrate, migrationStatus } from './db/migrate.ts';
import { users } from './db/users.ts';
import { hashPassword, passwordProblem } from './modules/auth/password.ts';

const [cmd, ...args] = process.argv.slice(2);
switch (cmd) {
  case 'migrate': { const done = migrate(db); console.log(done.length ? `적용: ${done.join(', ')}` : '이미 최신입니다'); break; }
  case 'migrate:status': for (const m of migrationStatus(db)) console.log(`${String(m.id).padStart(3)} ${m.applied ? '적용' : '대기'} ${m.name}${m.drift ? '  ⚠ SQL이 적용 당시와 다릅니다' : ''}`); break;
  case 'user:create': {
    const [email, password, role = 'user'] = args;
    if (!email || !password || !['admin', 'user'].includes(role)) { console.error('사용법: user:create <email> <password> [admin|user]'); process.exit(1); }
    const problem = passwordProblem(password); if (problem) { console.error(problem); process.exit(1); }
    if (users.byEmail(email)) { console.error('이미 있는 이메일입니다'); process.exit(1); }
    const id = users.create(email, email.split('@')[0], await hashPassword(password), role as 'admin' | 'user');
    if (users.count() === 1) users.adoptOrphanProjects(id);
    console.log(`생성: #${id} ${email} (${role})`); break;
  }
  case 'user:list': for (const u of users.list()) console.log(`#${u.id} ${u.email} ${u.role}${u.disabled ? ' (비활성)' : ''} · 프로젝트 ${u.projects}개`); break;
  case 'db:backup': {
    const out = path.resolve(args[0] || `pipeline-backup-${new Date().toISOString().slice(0, 10)}.db`);
    db.exec(`VACUUM INTO '${out.replace(/'/g, "''")}'`); console.log(`백업 완료: ${out}`); break;
  }
  default: console.error('명령: migrate | migrate:status | user:create | user:list | db:backup'); process.exit(cmd ? 1 : 0);
}
