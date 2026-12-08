import { useEffect, useState } from 'react';
import { api, fmtSec } from '../api';
import type { Meta, ProjectView } from '../types';
import { AssetRequests } from './AssetRequests';
import { notify, notifyError } from '../components/Toast';

const MODE_KO: Record<string, string> = { full: '실제 생성', saver: '영상 절약', offline: '오프라인 테스트' };
const KRW = 1400;   // 원화 환산 참고용 환율
const TTS_RATE = 0.2, RW_CREDITS = 20;   // 서버 기본 단가와 같은 값(표시용)
const PURPOSE_KO: Record<string, string> = { plan: '기획', script: '대본', prompt: '영상 프롬프트', motion: '모션그래픽 구성', vision: '이미지 분석', verify: '검수' };
const PIPE = [
  { key: 'plan', label: '기획서·대본', desc: '시놉시스 · 씬 구성표 · 씬 대본' },
  { key: 'generate', label: '클립 생성', desc: '15초 분할 → TTS → 프롬프트 → 영상' },
  { key: 'timeline', label: '타임라인', desc: '클립 조립 · 자막' },
  { key: 'export', label: '최종 합성', desc: 'FFmpeg export' },
];

export function ProgressView({ view, reload, meta, setView }: { view: ProjectView; reload: () => void; meta?: Meta | null; setView?: (v: ProjectView) => void }) {
  const { project: p, clips, scenes, events, cost } = view;
  const [now, setNow] = useState(Date.now());
  useEffect(() => { if (!p.running) return; const t = setInterval(() => setNow(Date.now()), 500); return () => clearInterval(t); }, [p.running]);
  const act = async (path: string, body: any = {}) => { try { await api('POST', `/api/projects/${p.id}/${path}`, body); reload(); } catch (e) { notifyError(e); } };

  const stageIdx = p.running ? PIPE.findIndex(s => s.key === p.stage) : (p.status === 'done' || p.status === 'partial') ? PIPE.length : -1;
  const elapsed = p.started_at ? ((p.running ? now : p.finished_at ? Date.parse(p.finished_at) : now) - Date.parse(p.started_at)) / 1000 : 0;
  const count = (k: 'tts_status' | 'prompt_status' | 'video_status') => clips.filter(c => c[k] === 'done').length;
  const failed = clips.filter(c => [c.tts_status, c.prompt_status, c.video_status].includes('failed'));
  const sceneOf = (sid: number) => scenes.find(s => s.id === sid);
  const narr = clips.reduce((a, c) => a + (c.duration_ms || 0), 0) / 1000;

  const done = p.status === 'done' || p.status === 'partial';
  const waitingAssets = p.status === 'needs_assets';
  const genFrac = clips.length ? (count('tts_status') + count('prompt_status') + count('video_status')) / (3 * clips.length) : 0;
  const planPart = clips.length || stageIdx > 0 ? 8 : p.running && p.stage === 'plan' ? 4 : 0;
  const exportPart = stageIdx >= 3 ? 15 * (view.render?.progress ?? 0) / 100 : 0;
  const pct = done ? 100 : waitingAssets ? 8 : Math.min(99, Math.round(planPart + 70 * genFrac + (stageIdx === 2 ? 3.5 : stageIdx > 2 ? 7 : 0) + exportPart));
  const nMotion = clips.filter(c => c.kind === 'motion').length, nVideo = clips.filter(c => c.kind === 'video').length;
  const stageLabel = waitingAssets ? '이미지 요청' : p.status === 'failed' ? '실패' : p.status === 'stopped' ? '중지됨' : done ? (p.status === 'partial' ? '일부 실패' : '완료') : p.running ? (PIPE[stageIdx]?.label ?? '준비 중') : '시작 전';
  const claudeDetail = (cost.claude_by || []).map(b => `${PURPOSE_KO[b.purpose] || b.purpose} $${b.usd.toFixed(2)}`).join(' · ') || '호출 없음';
  const parts = [
    { key: 'claude', name: 'Claude', usd: cost.claude_usd, detail: claudeDetail },
    { key: 'tts', name: 'TTS (ElevenLabs)', usd: cost.tts_usd ?? 0, detail: `${cost.tts_chars.toLocaleString()}자` },
    { key: 'video', name: '시댄스 (Runway)', usd: cost.video_usd ?? 0, detail: `${cost.video_sec}초 · 약 ${(cost.video_credits ?? 0).toLocaleString()}크레딧` },
  ];
  const stepOf = (c: typeof clips[number]) => [c.tts_status, c.prompt_status, c.video_status].filter(x => x === 'done').length;
  return (
    <div className="page wide pv">
      {waitingAssets && setView && <AssetRequests view={view} meta={meta ?? null} setView={setView} />}
      <div className="pv-grid">
        <section className="pv-hero">
          <span className="pv-label">제작 진행 · {stageLabel}</span>
          <b className="pv-num">{pct}<small>%</small></b>
          <div className="pv-bars" aria-hidden>
            {(clips.length ? clips : Array.from({ length: 12 }, () => null)).map((c, i) => <i key={i} className={c && [c.tts_status, c.prompt_status, c.video_status].includes('running') ? 'run' : ''} style={{ ['--h' as any]: `${c ? 18 + stepOf(c) * 27 : 10}%` }} />)}
          </div>
          <em>{clips.length ? `클립 ${clips.length}개${p.mg_style ? ` · 모션그래픽 ${nMotion} · 시댄스 ${nVideo}` : ''}` : p.running ? 'Claude가 사료를 읽고 기획서를 쓰는 중…' : '아직 클립이 없습니다'}</em>
        </section>
        <section className="pv-tile">
          <span className="pv-label">경과 시간</span>
          <b className="pv-big">{fmtSec(elapsed)}</b>
          <em>{p.ready_ms ? `에디터 준비까지 ${(p.ready_ms / 1000).toFixed(1)}초` : p.running ? '생성 중' : '—'}</em>
        </section>
        <section className="pv-tile">
          <span className="pv-label">내레이션</span>
          <b className="pv-big">{narr ? `${narr.toFixed(1)}` : '—'}<small>초</small></b>
          <em>{clips.length ? `클립 ${clips.length}개 · TTS ${cost.tts_chars.toLocaleString()}자` : '—'}</em>
        </section>
        <section className="pv-cost">
          <div className="pv-cost-head">
            <div><span className="pv-label">총 사용 비용</span><b className="pv-big">${(cost.total_usd ?? cost.claude_usd).toFixed(2)}</b></div>
            <em className="muted small">약 ₩{Math.round((cost.total_usd ?? cost.claude_usd) * KRW).toLocaleString()} · 이 프로젝트에서 쓴 API 합계</em>
          </div>
          <div className="pv-cost-bar" aria-hidden>
            {parts.map(x => <i key={x.key} className={x.key} style={{ flexGrow: Math.max(x.usd, 0.0001) }} />)}
          </div>
          <ul className="pv-cost-list">
            {parts.map(x => (
              <li key={x.key}><i className={x.key} /><span><b>{x.name}</b><small>{x.detail}</small></span><em>${x.usd.toFixed(2)}</em></li>
            ))}
          </ul>
          <small className="muted">Claude는 실제 토큰 사용량으로 계산하고, TTS와 시댄스는 단가(1,000자당 ${TTS_RATE.toFixed(2)} · 시댄스 480p 초당 {RW_CREDITS}크레딧)로 환산한 추정치예요. 실제 청구는 각 서비스 요금제를 따라요.</small>
        </section>

        <section className="pv-steps">
          {PIPE.map((s, i) => {
            const st = p.status === 'failed' && i === stageIdx ? 'failed' : i < stageIdx ? 'done' : i === stageIdx ? 'active' : '';
            return (
              <div key={s.key} className={`pv-step ${st}`}>
                <div className="pv-dot">{i < stageIdx ? '✓' : i + 1}</div>
                <div><b>{s.label}</b><span>{s.desc}</span>
                  {s.key === 'generate' && clips.length > 0 && <small>TTS {count('tts_status')}/{clips.length} · 프롬프트 {count('prompt_status')}/{clips.length} · 영상 {count('video_status')}/{clips.length}</small>}
                  {s.key === 'export' && view.render?.status === 'running' && <small>{view.render.progress}%</small>}
                </div>
              </div>
            );
          })}
        </section>
        <section className="pv-up">
          <span className="pv-label">{done ? '완성됐어요' : waitingAssets ? '이미지를 기다리는 중' : p.running ? '진행 중' : 'Up next'}</span>
          {p.error && <div className="pv-err">{p.error}</div>}
          <div className="pv-actions">
            {p.running ? <button className="pv-btn stop" onClick={() => act('stop')}>중지</button> : <>
              {(p.status === 'plan_ready' || (p.status === 'draft' && !clips.length)) && <a className="pv-btn go" href={`#/new/${p.id}`}>마법사에서 이어하기 →</a>}
              {done && <a className="pv-btn go" href={`#/p/${p.id}/editor`}>에디터 열기 →</a>}
              {!waitingAssets && p.status !== 'plan_ready' && (p.status !== 'done' || failed.length > 0) && <button className={`pv-btn ${done ? '' : 'go'}`} onClick={() => act('run')}>{p.status === 'draft' ? '시작' : '재개 — 끝나지 않은 단계만'}</button>}
              <button className="pv-btn ghost" onClick={() => confirm('기획서부터 전부 다시 만들까요? (사료·사진은 유지)') && act('run', { restart: true })}>처음부터 다시</button>
            </>}
          </div>
        </section>

        <section className="pv-clips">
          <h3>클립별 진행 <span className="muted small">대본 → TTS → 프롬프트 → 영상</span></h3>
          {!clips.length ? <div className="muted">{p.running ? 'Claude가 사료를 읽고 기획서를 쓰는 중…' : '아직 클립이 없습니다'}</div> : (
            <div className="pv-clip-list">
              {clips.map(c => {
                const s = sceneOf(c.scene_id);
                const vlabel = c.video_status === 'done' && c.fallback_level ? `${c.kind === 'motion' ? '모션' : '영상'}(${c.fallback_level === 3 ? '사진모션' : `우회${c.fallback_level}`})` : c.kind === 'motion' ? '모션그래픽' : c.kind === 'video' && p.mg_style ? '영상(시댄스)' : '영상';
                return (
                  <div key={c.id} className={`pv-clip ${[c.tts_status, c.prompt_status, c.video_status].includes('failed') ? 'failed' : ''}`}>
                    <span className="pv-clip-no">{String(s?.ord ?? 0).padStart(2, '0')}-{String(c.seq).padStart(2, '0')}</span>
                    <span className={`pv-kind ${c.kind ?? ''}`}>{c.kind === 'motion' ? '모션그래픽' : c.kind === 'video' ? '시댄스' : '—'}</span>
                    <span className="pv-clip-text" title={c.text}>{c.text}</span>
                    <span className="pv-segs">
                      <Seg stage={c.tts_status} label={c.duration_ms ? `TTS ${(c.duration_ms / 1000).toFixed(1)}s` : 'TTS'} title={c.tts_error} />
                      <Seg stage={c.prompt_status} label={c.prompt_issues.length ? `프롬프트 ⚠${c.prompt_issues.length}` : '프롬프트'} title={c.prompt_error || c.prompt_issues.join('\n') || c.prompt_summary} />
                      <Seg stage={c.video_status} label={vlabel} title={c.video_error} />
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        <aside className="pv-side">
          {view.project.export_url && (
            <div className="pv-card">
              <h3>최종 영상</h3>
              <video className="final-video" src={view.project.export_url} controls />
              <div className="row gap">
                <a className="btn btn-sm" href={view.project.export_url + '?download=' + encodeURIComponent((p.title || 'history') + '.mp4')}>다운로드</a>
                <button className="btn btn-sm btn-ghost" onClick={() => api('POST', `/api/projects/${p.id}/open-folder`).then(r => notify(`산출 폴더: ${r.dir}`, 'success')).catch(notifyError)}>산출 폴더</button>
              </div>
            </div>
          )}
          <div className="pv-card log">
            <h3>로그</h3>
            {events.map(e => <div key={e.id} className={`log-row log-${e.level}`}><span className="mono muted">{new Date(e.ts.replace(' ', 'T') + 'Z').toTimeString().slice(0, 8)}</span> {e.clip_id ? <span className="muted">#{e.clip_id}</span> : null} {e.message}</div>)}
          </div>
        </aside>
      </div>
    </div>
  );
}

// 한 단계의 상태 막대 — 대기(회색) · 진행(움직임) · 완료(채움) · 실패(빨강)
function Seg({ stage, label, title }: { stage: 'pending' | 'running' | 'done' | 'failed'; label: string; title?: string | null }) {
  return <span className={`pv-seg ${stage}`} title={title || undefined}><i />{label}</span>;
}
