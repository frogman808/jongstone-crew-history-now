import type { Stage } from '../types';

const PROJECT: Record<string, [string, string]> = {
  draft: ['작성 중', 'gray'], needs_assets: ['이미지 요청', 'amber'], plan_ready: ['기획 완료', 'blue'], running: ['생성 중', 'blue'], done: ['완료', 'green'], partial: ['일부 실패', 'amber'], failed: ['실패', 'red'], stopped: ['중지됨', 'gray'],
};
export const StatusBadge = ({ status }: { status: string }) => {
  const [t, c] = PROJECT[status] || [status, 'gray'];
  return <span className={`badge badge-${c}`}>{status === 'running' && <i className="spin" />}{t}</span>;
};

const STAGE: Record<Stage, string> = { pending: '대기', running: '진행', done: '완료', failed: '실패' };
export const StageDot = ({ stage, label, title }: { stage: Stage; label: string; title?: string | null }) => (
  <span className={`stage stage-${stage}`} title={title || `${label} ${STAGE[stage]}`}>
    {stage === 'running' ? <i className="spin" /> : <i className="dot" />}{label}
  </span>
);
