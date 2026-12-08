// 선택한 클립 속성 — 자막·트림·전환·볼륨 / 테이크 교체 / 씬 재생성(디렉팅 메모) / 프롬프트 / 직접 업로드
import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { itemDur, type Timeline, type TimelineItem } from '@shared/timeline';
import type { Clip, ProjectView } from '../types';
import { notifyError } from '../components/Toast';
import { MotionCode } from './MotionCode';

interface Props {
  view: ProjectView; tl: Timeline; item: TimelineItem | null; clip: Clip | null; videoSec?: number; canSplit: boolean;
  onItem: (patch: Partial<TimelineItem>) => void; onRemove: () => void; onSettings: (s: Partial<Timeline['settings']>) => void;
  onSplit: () => void; onDuplicate: () => void; onTrimToPlayhead: (side: 'in' | 'out') => void;
  setView: (v: ProjectView) => void;
}

const SOURCE_KO: Record<string, string> = { runway: 'Runway', kenburns: '사진 모션', motion: '모션그래픽', upload: '업로드' };

export function Inspector({ view, tl, item, clip, videoSec, canSplit, onItem, onRemove, onSettings, onSplit, onDuplicate, onTrimToPlayhead, setView }: Props) {
  const [directing, setDirecting] = useState(clip?.directing || '');
  const [prompt, setPrompt] = useState(clip?.prompt_text || '');
  const [text, setText] = useState(clip?.text || '');
  const fileRef = useRef<HTMLInputElement>(null);
  useEffect(() => { setDirecting(clip?.directing || ''); setPrompt(clip?.prompt_text || ''); setText(clip?.text || ''); }, [clip?.id, clip?.prompt_text, clip?.text]);   // eslint-disable-line
  const call = async (method: string, url: string, body?: any) => { try { setView(await api(method, url, body)); } catch (e) { notifyError(e); } };
  const scene = clip ? view.scenes.find(s => s.id === clip.scene_id) : null;
  const busy = !!clip?.busy || view.project.running;

  if (!clip) return (
    <div className="inspector">
      <div className="panel-title">내보내기 설정</div>
      <div className="insp-body">
        <label className="check"><input type="checkbox" checked={tl.settings.burnSubtitles} onChange={e => onSettings({ burnSubtitles: e.target.checked })} /> 자막을 영상에 굽기 <span className="muted small">(끄더라도 SRT·소프트 자막은 함께 저장)</span></label>
        <label>자막 크기 <input type="range" min={0.6} max={1.6} step={0.05} value={tl.settings.subtitleScale} onChange={e => onSettings({ subtitleScale: +e.target.value })} /> <span className="mono">{Math.round(tl.settings.subtitleScale * 100)}%</span></label>
        <label>페이드 길이 <input type="range" min={0.2} max={1.2} step={0.1} value={tl.settings.fadeSec} onChange={e => onSettings({ fadeSec: +e.target.value })} /> <span className="mono">{tl.settings.fadeSec.toFixed(1)}s</span></label>
        <p className="muted small">타임라인에서 클립을 선택하면 자막·트림·전환을 고치고, 그 씬만 다시 생성하거나 다른 테이크로 교체할 수 있습니다.</p>
        <ul className="muted small shortcuts"><li><kbd>Space</kbd> 재생/정지 · <kbd>S</kbd> 재생 위치에서 나누기</li><li><kbd>⌘D</kbd> 복제 · <kbd>Delete</kbd> 빼기 · <kbd>⌘Z</kbd> 실행 취소</li><li>블록 끌기 = 순서 변경, 양끝 = 트림, ◆ = 페이드, 우클릭 = 메뉴</li><li><kbd>?</kbd> 전체 단축키</li></ul>
      </div>
    </div>
  );

  const isMotionCode = /data-composition-id/.test(clip.prompt_text || '');
  const isSeedance = !isMotionCode && (clip.kind as string) !== 'still' && view.project.gen_mode === 'full';
  const regenVideo = () => call('POST', `/api/clips/${clip.id}/regenerate`, { from: 'video' });
  const regenSeedance = () => {
    if (confirm(`이 클립을 시댄스로 다시 만듭니다.\n${clip.video_sec}초 · 약 ${clip.video_credits}크레딧 ($${((clip.video_credits || 0) / 100).toFixed(2)})\n안전 필터에 걸려 참고 사진을 빼고 다시 시도하면 요청이 더 나갈 수 있습니다.\n새로 만들지 못하면 지금 영상을 그대로 둡니다.`)) regenVideo();
  };
  const audioOff = item?.audioOffset || 0;
  const audio = Math.max(0, (clip.duration_ms || 0) / 1000 - audioOff);
  return (
    <div className="inspector">
      <div className="panel-title">씬 {String(scene?.ord ?? 0).padStart(2, '0')}-{String(clip.seq).padStart(2, '0')} <span className="muted small">{scene?.title} · {scene?.mode === 'character' ? `${scene.speaker} 대사` : '내레이션'}</span></div>
      <div className="insp-body">
        {item && <>
          <section>
            <h4>자막</h4>
            <textarea rows={3} value={item.subtitle ?? clip.text} onChange={e => onItem({ subtitle: e.target.value === clip.text ? null : e.target.value })} />
            {item.subtitle != null && <button className="btn btn-xs btn-ghost" onClick={() => onItem({ subtitle: null })}>내레이션 원문으로</button>}
          </section>
          <section className="grid2 tight">
            <label>시작(트림)<input type="number" step={0.1} min={0} value={item.in} onChange={e => onItem({ in: Math.max(0, Math.min(+e.target.value, item.out - 0.5)) })} /></label>
            <label>끝(트림)<input type="number" step={0.1} value={item.out} onChange={e => onItem({ out: Math.max(item.in + 0.5, Math.min(+e.target.value, videoSec ?? 999)) })} /></label>
            <div className="muted small span2">클립 {itemDur(item).toFixed(1)}초 · 내레이션 {audio.toFixed(1)}초{audioOff > 0 && ` (${audioOff.toFixed(1)}초 지점부터 이어서)`} · 원본 영상 {videoSec ? `${videoSec.toFixed(1)}초` : '-'}
              {audio > itemDur(item) + 0.05 && <span className="warn-text"> — 내레이션이 잘립니다</span>}</div>
            <label>앞 전환<select value={item.transition} onChange={e => onItem({ transition: e.target.value as any })}><option value="cut">컷</option><option value="fade">페이드</option><option value="zoom">줌 (앞 클립 확대 → 이 클립 줌아웃)</option></select></label>
            <label>내레이션 볼륨<input type="range" min={0} max={2} step={0.05} value={item.volume} onChange={e => onItem({ volume: +e.target.value })} /></label>
          </section>
          <section>
            <h4>편집 <span className="muted small">재생 위치 기준</span></h4>
            <div className="row gap wrap">
              <button className="btn btn-sm" disabled={!canSplit} onClick={onSplit} title="S">✂ 여기서 나누기</button>
              <button className="btn btn-sm" onClick={() => onTrimToPlayhead('in')} title="[">시작을 여기로</button>
              <button className="btn btn-sm" onClick={() => onTrimToPlayhead('out')} title="]">끝을 여기로</button>
              <button className="btn btn-sm btn-ghost" onClick={onDuplicate} title="⌘D">복제</button>
            </div>
          </section>
        </>}

        <section>
          <h4>테이크 <span className="muted small">이 씬의 영상 버전</span></h4>
          <div className="takes">
            {clip.takes.slice().reverse().map(t => {
              const cur = clip.video_url === t.url;
              return (
                <div key={t.id} className={`take ${cur ? 'on' : ''}`}>
                  <video src={t.url + '#t=0.5'} muted preload="metadata" onMouseEnter={e => e.currentTarget.play()} onMouseLeave={e => { e.currentTarget.pause(); }} />
                  <div className="small"><b>{SOURCE_KO[t.source] || t.source}</b>{t.level_ko && t.source === 'runway' && t.fallback_level ? ` · ${t.level_ko}` : ''}<div className="muted">{t.created_at.slice(5, 16)}</div></div>
                  {cur ? <span className="badge badge-green">사용 중</span> : <button className="btn btn-xs" disabled={busy} onClick={() => call('PUT', `/api/clips/${clip.id}/take`, { takeId: t.id })}>사용</button>}
                </div>
              );
            })}
            {!clip.takes.length && <div className="muted small">아직 영상이 없습니다</div>}
          </div>
          {clip.video_error && <div className="note-err small">{clip.video_error}</div>}
        </section>

        <section>
          <h4>이 씬만 다시 만들기</h4>
          <textarea rows={2} value={directing} placeholder="디렉팅 메모 (예: 더 가까이, 촛불 조명, 인물은 뒷모습으로)" onChange={e => setDirecting(e.target.value)}
            onBlur={() => directing !== clip.directing && call('PUT', `/api/clips/${clip.id}`, { directing })} />
          <div className="row gap wrap">
            <button className={`btn btn-sm ${isSeedance ? '' : 'btn-primary'}`} disabled={busy} onClick={async () => { if (directing !== clip.directing) await api('PUT', `/api/clips/${clip.id}`, { directing }); call('POST', `/api/clips/${clip.id}/regenerate`, { from: 'prompt' }); }}>프롬프트부터 재생성</button>
            {isSeedance
              ? <button className="btn btn-sm btn-primary" disabled={busy} onClick={regenSeedance}>↻ 시댄스 영상 재생성 (약 {clip.video_credits}크레딧)</button>
              : <button className="btn btn-sm" disabled={busy} onClick={regenVideo}>{isMotionCode ? '같은 코드로 다시 렌더' : '같은 프롬프트로 새 테이크'}</button>}
            <button className="btn btn-sm btn-ghost" disabled={busy} onClick={() => fileRef.current?.click()}>영상 직접 올리기</button>
            <input ref={fileRef} type="file" accept="video/*" hidden onChange={e => { const f = e.target.files?.[0]; if (!f) return; const fd = new FormData(); fd.append('files', f); call('POST', `/api/clips/${clip.id}/upload-video`, fd); e.target.value = ''; }} />
          </div>
          {clip.busy && <div className="muted small"><i className="spin" /> 생성 중… (TTS {clip.tts_status} · 프롬프트 {clip.prompt_status} · 영상 {clip.video_status})</div>}
        </section>

        <details>
          <summary>대사 수정</summary>
          <textarea rows={3} value={text} onChange={e => setText(e.target.value)} />
          <button className="btn btn-sm" disabled={busy || text === clip.text} onClick={async () => {
            if (!confirm('대사를 바꾸면 이 클립의 음성·프롬프트·영상을 다시 만듭니다. 진행할까요?')) return;
            try { await api('PUT', `/api/clips/${clip.id}`, { text }); setView(await api('POST', `/api/clips/${clip.id}/regenerate`, { from: 'tts' })); } catch (e) { notifyError(e); }
          }}>저장하고 음성부터 재생성</button>
        </details>

        {isMotionCode ? <MotionCode key={clip.id} clip={clip} busy={busy} setView={setView} /> : (
        <details>
          <summary>영상 프롬프트 {clip.prompt_issues.length ? <span className="warn-text">⚠ {clip.prompt_issues.length}</span> : <span className="ok-text">✓ 체크리스트 통과</span>}</summary>
          {clip.prompt_summary && <p className="small">{clip.prompt_summary}</p>}
          {clip.prompt_issues.map((i, k) => <div key={k} className="warn-text small">⚠ {i}</div>)}
          <textarea className="mono prompt-box" rows={12} value={prompt} onChange={e => setPrompt(e.target.value)} />
          <button className="btn btn-sm" disabled={busy || prompt === clip.prompt_text} onClick={() => call('PUT', `/api/clips/${clip.id}`, { prompt_text: prompt })}>프롬프트 저장 (검증)</button>
        </details>
        )}

        {item && <button className="btn btn-sm btn-danger-ghost" onClick={onRemove}>타임라인에서 빼기</button>}
      </div>
    </div>
  );
}
