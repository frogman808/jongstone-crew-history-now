import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import type { Meta, ProjectView } from '../types';
import { go } from '../App';
import { StylePicker } from './StylePicker';
import { PlanEditor } from './PlanEditor';
import { notifyError } from '../components/Toast';

// 새 영상 만들기 마법사 — 한 화면에 한 단계씩.
//  1 모션그래픽 스타일 → 2 영상 생성 스타일 → 3 영상 설정(길이 등 — 기획 전에 정해야 AI가 길이에 맞게 요약) → 4 내용 → (AI가 기획) → 5 씬별 수정·이미지 → 생성 시작
interface PendingAsset { file: File; url: string; role: string; note: string; sent?: boolean }

const SAMPLE = {
  topic: '세종대왕의 훈민정음 창제',
  source: `세종(1397~1450)은 조선의 제4대 왕으로 1418년에 즉위하였다.
세종은 궁중에 집현전을 두고 젊은 학자들을 모아 학문을 연구하게 하였다.
당시 조선의 백성들은 한자를 배우기 어려워 억울한 일을 당해도 글로 호소하기 힘들었다.
1443년(세종 25년) 세종은 백성을 위한 새 문자인 훈민정음 스물여덟 자를 창제하였다.
훈민정음 서문에는 "나라의 말이 중국과 달라 문자와 서로 통하지 아니하므로, 어리석은 백성이 이르고자 하는 바가 있어도 마침내 제 뜻을 펴지 못하는 사람이 많다. 내가 이를 불쌍히 여겨 새로 스물여덟 글자를 만드니, 사람마다 쉽게 익혀 날마다 쓰는 데 편하게 하고자 할 따름이다."라고 적혀 있다.
1444년 집현전 부제학 최만리 등은 새 문자 창제에 반대하는 상소를 올렸으나 세종은 뜻을 굽히지 않았다.
자음의 기본자 ㄱ, ㄴ, ㅁ, ㅅ, ㅇ은 소리를 낼 때 발음 기관의 모양을 본떠 만들었다.
모음의 기본자 ·, ㅡ, ㅣ는 각각 하늘, 땅, 사람의 모양을 본떠 만들었다.
1446년(세종 28년) 훈민정음은 반포되었으며, 정인지 등 집현전 학자들이 글자를 만든 원리와 쓰임을 풀이한 해례본을 함께 펴냈다.
훈민정음 해례본은 대한민국 국보로 지정되었으며, 1997년 유네스코 세계기록유산에 등재되었다.`,
  notes: '첫 장면은 한글 서예가 먹으로 번지는 수묵화 느낌. 중간에 세종이 야근하는 브이로그처럼 카메라에 직접 말하며 해례본을 보여주는 장면. 마지막은 오늘날 한글의 의미로 마무리.',
};
const STYLE_ART: Record<string, string> = { casual: 'Casual', real: 'Real', anime: 'Anime' };
const CPS = 7;   // 한국어 내레이션 초당 글자 수 (서버 NARRATION_CPS 기본값과 같음)
const STEPS = ['모션그래픽 스타일', '영상 생성 스타일', '영상 설정', '내용', '씬 · 이미지'];

export function NewProject({ meta, resumeId }: { meta: Meta; resumeId?: number }) {
  const [step, setStep] = useState(1);
  const [pid, setPid] = useState<number | null>(resumeId ?? null);
  const [view, setView] = useState<ProjectView | null>(null);
  const [planning, setPlanning] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  // 1·2
  const [mgStyles, setMgStyles] = useState<string[]>(() => { const d = (meta.mgStyles || []).find(s => s.slug === 'archive-lighttable')?.slug || (meta.mgStyles || []).find(s => s.recommended)?.slug; return d ? [d] : []; });
  const mgStyle = mgStyles[0] || '';
  const [style, setStyle] = useState('real');
  // 4
  const [topic, setTopic] = useState(''), [title, setTitle] = useState(''), [source, setSource] = useState(''), [notes, setNotes] = useState('');
  const [audience, setAudience] = useState('middle'), [perspective, setPerspective] = useState('narrator');
  const [assets, setAssets] = useState<PendingAsset[]>([]);
  const [drag, setDrag] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const planned = useRef('');   // 마지막으로 기획한 입력 — 바뀌지 않았다면 4단계로 바로 간다
  // 3
  const [targetSec, setTargetSec] = useState(60), [aspect, setAspect] = useState<'16:9' | '9:16'>('16:9');
  const [voice, setVoice] = useState(meta.voices[0]?.id || ''), [charVoice, setCharVoice] = useState('');

  const assetsRef = useRef(assets); assetsRef.current = assets;
  useEffect(() => () => assetsRef.current.forEach(a => URL.revokeObjectURL(a.url)), []);

  // 이어하기: #/new/:id — 만들던 프로젝트를 불러온다
  useEffect(() => {
    if (!resumeId) return;
    api<ProjectView>('GET', `/api/projects/${resumeId}`).then(v => {
      const p = v.project; setView(v); setPid(p.id);
      setMgStyles(p.mg_styles ? p.mg_styles.split(',').filter(Boolean) : p.mg_style ? [p.mg_style] : []); setStyle(p.style); setTopic(p.topic); setTitle(p.title); setSource(p.source_text); setNotes(p.notes);
      setAudience(p.audience); setPerspective(p.perspective); setAspect(p.aspect); setVoice(p.voice_id || meta.voices[0]?.id || ''); setCharVoice(p.character_voice_id || ''); setTargetSec(p.target_sec || 60);
      planned.current = fingerprint(p.topic, p.title, p.source_text, p.notes, p.audience, p.perspective, p.style, p.mg_styles || p.mg_style || '', 0, p.target_sec || 60, p.aspect);
      if (p.status === 'running' && p.stage === 'plan') { setStep(4); setPlanning(true); } else if (v.scenes.length) { setStep(5); } else setStep(4);
    }).catch(notifyError);
  }, [resumeId]);   // eslint-disable-line

  const fingerprint = (...a: (string | number)[]) => a.join('\u0001');
  const contentKey = () => fingerprint(topic, title, source, notes, audience, perspective, style, mgStyles.join(','), assets.length, targetSec, aspect);

  const guessRole = (name: string) => /인물|어진|초상|portrait|person|king|왕/i.test(name) ? 'person' : /복식|의복|옷|관복|곤룡포|hanbok|costume/i.test(name) ? 'costume'
    : /유물|해례|도자|그릇|artifact|relic|책/i.test(name) ? 'artifact' : /배경|궁|궁궐|전경|건물|서재|palace|background/i.test(name) ? 'background' : 'other';
  const addFiles = async (files: FileList | File[]) => {
    const list = [...files];
    for (const f of list.filter(f => /\.(txt|md)$/i.test(f.name))) { const t = await f.text(); setSource(s => (s.trim() ? s.trim() + '\n' : '') + t.trim()); }
    const media = list.filter(f => f.type.startsWith('image/') || f.type.startsWith('video/'));
    setAssets(a => [...a, ...media.map(file => ({ file, url: URL.createObjectURL(file), role: guessRole(file.name), note: '' }))]);
  };
  const setA = (i: number, f: Partial<PendingAsset>) => setAssets(a => a.map((x, k) => k === i ? { ...x, ...f } : x));

  // 3 → 4: 프로젝트를 만들거나 고치고, 기획만 먼저 돌려서 끝날 때까지 기다린다
  const makePlan = async (restart: boolean) => {
    setErr(''); setBusy(true);
    try {
      const body = { topic, title, source_text: source, notes, style, aspect, audience, perspective, voice_id: voice, character_voice_id: charVoice || null, mg_style: mgStyle, mg_styles: mgStyles.join(','), ask_assets: 1 };
      let id = pid;
      if (id == null) { const v = await api<ProjectView>('POST', '/api/projects', { ...body, gen_mode: 'full', target_sec: targetSec }); id = v.project.id; setPid(id); }
      else await api('PUT', `/api/projects/${id}`, { topic, title, source_text: source, notes, style, audience, perspective, mg_style: mgStyle, mg_styles: mgStyles.join(','), target_sec: targetSec, aspect, voice_id: voice, character_voice_id: charVoice || null });
      const fresh = assets.filter(a => !a.sent);
      if (fresh.length) {
        const fd = new FormData();
        for (const a of fresh) { fd.append('files', a.file); fd.append('roles', a.role); fd.append('notes', a.note); }
        await api('POST', `/api/projects/${id}/upload`, fd);
        setAssets(as => as.map(a => ({ ...a, sent: true })));
      }
      await api('POST', `/api/projects/${id}/plan`, { restart });
      setPlanning(true);
      for (;;) {
        await new Promise(r => setTimeout(r, 1500));
        const v = await api<ProjectView>('GET', `/api/projects/${id}`);
        if (v.project.status === 'running') continue;
        setPlanning(false);
        if (v.project.status === 'plan_ready') {
          setView(v); planned.current = contentKey();
          setStep(5);
        } else setErr(v.project.error || '기획을 만들지 못했어요. 내용을 확인하고 다시 시도해 주세요.');
        break;
      }
    } catch (e: any) { setPlanning(false); setErr(e.message); }
    finally { setBusy(false); }
  };

  const next = async () => {
    setErr('');
    if (step === 4) {
      if (!topic.trim()) return setErr('주제를 입력하세요');
      if (source.trim().length < 50 && notes.trim().length < 20) return setErr('사료 텍스트를 50자 이상 쓰거나, 만들고 싶은 이야기를 20자 이상 적어 주세요');
      if (view && view.scenes.length && planned.current === contentKey()) return setStep(5);   // 바뀐 게 없으면 기획을 다시 받지 않는다
      if (view?.scenes.length && !confirm('길이·스타일·내용이 바뀌어서 AI 기획을 다시 받아야 해요.\n씬별로 고친 내용과 이미지 연결은 사라지고, 올려 둔 이미지 파일은 남아요. 계속할까요?')) return;
      return makePlan(!!view?.scenes.length);
    }
    setStep(s => Math.min(5, s + 1));
  };

  const replan = async () => {
    if (!confirm('AI 기획을 처음부터 다시 받을까요?\n씬별로 고친 내용과 올린 요청 이미지 연결은 사라지고, 올려 둔 이미지 파일은 남아요.')) return;
    setStep(4); await makePlan(true);
  };

  const start = async () => {
    if (pid == null) return; setErr(''); setBusy(true);
    try {
      await api('POST', `/api/projects/${pid}/assets/confirm`);
      go(`#/p/${pid}/progress`);
    } catch (e: any) { setErr(e.message); setBusy(false); }
  };

  const nVideo = view?.scenes.filter(s => (s as any).render === 'video' || s.mode === 'character').length ?? 0;
  const narrChars = view?.scenes.reduce((n, s) => n + s.text.length, 0) ?? 0;
  const estSec = Math.round(narrChars / CPS);
  // 시댄스는 전체 길이의 20%까지만 만든다 (서버 mix.ts 와 같은 상한)
  const wantedSec = Math.round((view?.scenes.filter(s => (s as any).render === 'video' || s.mode === 'character').reduce((n, s) => n + s.text.length, 0) ?? 0) / CPS);
  const capSec = Math.floor((estSec || targetSec) * 0.2);
  const videoSec = Math.min(wantedSec, capSec);
  const openReq = view?.scenes.flatMap(s => s.needs || []).filter(n => n.required && n.asset_id == null && !n.skipped).length ?? 0;

  return (
    <div className="page wz">
      <div className="row-between wz-top">
        <h1>새 역사 영상</h1>
        {step === 4 && !planning && <button className="btn btn-ghost" onClick={() => { setTopic(SAMPLE.topic); setSource(SAMPLE.source); setNotes(SAMPLE.notes); }}>예시 채우기 (훈민정음)</button>}
      </div>

      <ol className="wz-steps">
        {STEPS.map((l, i) => {
          const n = i + 1, state = n === step ? 'on' : n < step ? 'done' : '';
          const reachable = n < step && !planning && !busy;
          return <li key={l} className={state}><button type="button" disabled={!reachable} onClick={() => setStep(n)}><i>{n < step ? '✓' : n}</i><span>{l}</span></button></li>;
        })}
      </ol>

      <div className="wz-body">
        {planning ? <Planning /> : <>
          {step === 1 && (
            <section className="card form-section">
              <h3>모션그래픽 스타일 <span className="muted small">영상의 80% 이상을 차지하는 그림 스타일 — 66종 중 여러 개를 골라도 돼요. 여러 개면 AI가 씬마다 어울리는 걸 배정해요</span></h3>
              <StylePicker styles={meta.mgStyles || []} values={mgStyles} onChange={setMgStyles} />
            </section>
          )}
          {step === 2 && (
            <section className="card form-section">
              <h3>영상 생성 스타일 <span className="muted small">{mgStyle ? '전체 길이의 15~20%만 AI 영상 모델(시댄스, 480p)로 만드는 재연 장면이에요. 그 장면의 화면 스타일을 고르세요' : '전체 길이의 15~20%만 AI 영상(시댄스, 480p)이고 나머지는 사진 모션이에요. 영상 장면의 화면 스타일을 고르세요'}</span></h3>
              <div className="style-cards">
                {meta.styles.map(s => (
                  <button key={s.id} className={`style-card ${style === s.id ? 'on' : ''} style-${s.id}`} onClick={() => setStyle(s.id)}>
                    <span className="style-art">{STYLE_ART[s.id]}</span><b>{s.name}</b><span className="muted small">{s.desc}</span>
                  </button>
                ))}
              </div>
            </section>
          )}
          {step === 3 && (
            <section className="card form-section">
              <h3>영상 설정 <span className="muted small">길이를 먼저 정해 두면, 사료가 길어도 AI가 핵심만 추려 이 길이에 맞게 씬별 시간을 나눠요</span></h3>
              <div className="grid2">
                <label>목표 길이
                  <div className="row gap len-custom"><input type="number" min={15} max={1800} step={5} value={targetSec} onChange={e => setTargetSec(Math.max(15, Math.min(1800, +e.target.value || 15)))} /><span className="muted small">초 ({Math.floor(targetSec / 60)}분 {targetSec % 60}초) — 씬 {Math.min(12, Math.max(2, Math.round(targetSec / 20)))}개 안팎, 내레이션 약 {(targetSec * CPS).toLocaleString()}자</span></div>
                  <div className="row gap" style={{ marginTop: 6 }}>{[30, 60, 90, 180, 300].map(t => <button key={t} type="button" className={`btn btn-xs ${targetSec === t ? 'btn-primary' : ''}`} onClick={() => setTargetSec(t)}>{t >= 60 ? `${t / 60}분` : `${t}초`}</button>)}</div>
                </label>
                <label>화면비
                  <div className="seg">{(['16:9', '9:16'] as const).map(a => <button key={a} type="button" className={aspect === a ? 'on' : ''} onClick={() => setAspect(a)}>{a === '16:9' ? '16:9 가로' : '9:16 쇼츠'}</button>)}</div>
                </label>
                <label>나레이션 보이스
                  <select value={voice} onChange={e => setVoice(e.target.value)}>{meta.voices.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}</select>
                </label>
                <label>인물 대사 보이스
                  <select value={charVoice} onChange={e => setCharVoice(e.target.value)}>
                    <option value="">씬별 설정대로 (AI가 인물에 맞게 정함)</option>{(meta.charVoices || []).map(v => <option key={v.id} value={v.id}>모든 인물: {v.name}</option>)}
                  </select>
                </label>
              </div>
            </section>
          )}
          {step === 4 && (
            <section className="card form-section">
              <h3>어떤 영상을 만들까요? <span className="muted small">여기까지 쓰면 AI가 씬을 나누고 필요한 이미지를 알려 줘요</span></h3>
              <div className="grid2">
                <label>주제 *<input value={topic} onChange={e => setTopic(e.target.value)} placeholder="예: 세종대왕의 훈민정음 창제" /></label>
                <label>영상 제목 <span className="muted">(비우면 AI가 지음)</span><input value={title} onChange={e => setTitle(e.target.value)} /></label>
              </div>
              <label>사료 · 사실 텍스트 <span className="muted">— 검증된 사실만. 대본은 이 텍스트의 사실로만 만들어지고, 씬마다 근거 문장을 원문과 대조해요. (.txt/.md 끌어놓기 가능)</span>
                <textarea className="source" value={source} onChange={e => setSource(e.target.value)} rows={9}
                  placeholder="교과서·사료·도록 등에서 확인된 사실을 붙여넣으세요" onDrop={e => { e.preventDefault(); addFiles(e.dataTransfer.files); }} />
              </label>
              <div className="muted small">{source.length.toLocaleString()}자</div>
              <label>만들고 싶은 이야기 · 연출 <span className="muted">(선택 — 뭉뚱그려 써도 돼요. 장면 순서, 분위기, 하고 싶은 대사, 보여주고 싶은 것)</span>
                <textarea rows={4} value={notes} onChange={e => setNotes(e.target.value)} placeholder={'예) 첫 장면은 한글 서예가 먹으로 번지는 수묵화 느낌으로. 중간에 세종이 야근하는 브이로그처럼 카메라에 직접 말하고, 마지막에 해례본을 보여주며 웃기. 끝은 오늘날 한글의 의미로.'} />
              </label>
              <div className="grid2">
                <label>시청 대상
                  <select value={audience} onChange={e => setAudience(e.target.value)}><option value="elementary">초등학생</option><option value="middle">중·고등학생</option><option value="general">일반·박물관</option></select>
                </label>
                <label>서술 시점
                  <select value={perspective} onChange={e => setPerspective(e.target.value)}><option value="narrator">내레이터 (3인칭)</option><option value="character">역사 인물 1인칭</option></select>
                </label>
              </div>
              <h4 className="wz-sub">이미 가진 이미지 <span className="muted small">(선택 — 없어도 돼요. 부족한 이미지는 다음 단계에서 AI가 알려 줘요)</span></h4>
              <div className={`dropzone ${drag ? 'drag' : ''}`} onClick={() => fileInput.current?.click()}
                onDragOver={e => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)}
                onDrop={e => { e.preventDefault(); setDrag(false); addFiles(e.dataTransfer.files); }}>
                사진을 끌어다 놓거나 클릭해서 고르세요
                <input ref={fileInput} type="file" multiple accept="image/*,video/*,.txt,.md" hidden onChange={e => { if (e.target.files) addFiles(e.target.files); e.target.value = ''; }} />
              </div>
              {!!assets.length && (
                <div className="asset-grid">
                  {assets.map((a, i) => (
                    <div key={a.url} className="asset-card">
                      {a.file.type.startsWith('video/') ? <video src={a.url} muted /> : <img src={a.url} alt="" />}
                      <div className="role-tags">{meta.roles.map(r => <button key={r.id} type="button" className={`tag ${a.role === r.id ? 'on' : ''}`} onClick={() => setA(i, { role: r.id })} disabled={a.sent}>{r.name}</button>)}</div>
                      <input value={a.note} disabled={a.sent} onChange={e => setA(i, { note: e.target.value })} placeholder="설명 (예: 세종 어진 — 익선관·곤룡포)" />
                      {!a.sent && <button type="button" className="btn btn-ghost btn-xs" onClick={() => setAssets(x => x.filter((_, k) => k !== i))}>제거</button>}
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}
          {step === 5 && view && <>
            <PlanEditor view={view} meta={meta} setView={setView} onReplan={replan} />
            <section className="card form-section">
              <h3>만들기 전 확인 <span className="muted small">시작하면 씬별 프롬프트를 만들고 모션그래픽과 시댄스 영상을 생성해요</span></h3>
              <div className="wz-recap">
                <div><b>{view.scenes.length}</b><span>씬</span></div>
                <div><b>{nVideo}</b><span>시댄스 영상 씬</span></div>
                <div><b>{estSec}초</b><span>내레이션 기준 (목표 {targetSec}초)</span></div>
                <div><b>약 {(videoSec * 20).toLocaleString()}</b><span>예상 Runway 크레딧 (시댄스 최대 {capSec}초)</span></div>
                <div className={openReq ? 'warn' : ''}><b>{openReq}</b><span>비어 있는 필수 이미지</span></div>
              </div>
              {wantedSec > capSec && <div className="note-warn">시댄스로 고른 씬이 약 {wantedSec}초인데 상한은 {capSec}초(전체의 20%)예요. 인물이 말하는 씬부터 상한 안에서만 시댄스로 만들고, 넘치는 부분은 {mgStyle ? '모션그래픽' : '사진 모션'}으로 바뀌어요. 바뀐 인물 대사는 목소리는 유지되지만 입 모양(립싱크)은 없어요.</div>}
              {openReq > 0 && <div className="note-warn">필수 이미지 {openReq}개가 비어 있어요. 그대로 진행하면 해당 씬은 이미지 없이 만들어서, 인물 얼굴이나 책 글자가 다르게 나올 수 있어요.</div>}
              <div className="note-warn">영상 생성 장면이 끝까지 실패하면 사진 모션으로 대체해요. 시작하면 진행 화면으로 이동합니다.</div>
            </section>
          </>}
        </>}
      </div>

      {err && <div className="note-err">{err}</div>}
      {!planning && (
        <div className="wz-nav">
          <button type="button" className="btn" disabled={step === 1 || busy} onClick={() => setStep(s => Math.max(1, s - 1))}>← 이전</button>
          <span className="muted small wz-hint">{step === 3 ? '길이를 먼저 정하면 AI가 그 길이에 맞게 요약해요' : step === 4 ? '다음을 누르면 AI가 기획을 만들어요 (보통 20~40초)' : '씬 내용과 이미지를 고쳤으면 영상 만들기'}</span>
          {step < 5
            ? <button type="button" className="btn btn-primary btn-lg" disabled={busy} onClick={next}>{step === 4 ? 'AI 기획 받기 →' : '다음 →'}</button>
            : <button type="button" className="btn btn-primary btn-lg" disabled={busy} onClick={start}>{busy ? '시작하는 중…' : '영상 만들기 →'}</button>}
        </div>
      )}
    </div>
  );
}

function Planning() {
  const lines = ['사료와 이야기를 읽는 중', '씬을 나누고 대사를 쓰는 중', '모션그래픽·시댄스 장면을 나누는 중', '필요한 이미지를 정리하는 중'];
  const [i, setI] = useState(0);
  useEffect(() => { const t = setInterval(() => setI(x => Math.min(lines.length - 1, x + 1)), 7000); return () => clearInterval(t); }, []);   // eslint-disable-line
  return (
    <div className="wz-planning card">
      <div className="wz-orb" aria-hidden />
      <h2>AI가 기획하는 중이에요</h2>
      <ul>{lines.map((l, k) => <li key={l} className={k < i ? 'done' : k === i ? 'on' : ''}>{k < i ? '✓' : k === i ? '…' : '·'} {l}</li>)}</ul>
      <p className="muted small">영상 생성은 아직 시작하지 않아요. 기획이 끝나면 씬별로 확인하고 고칠 수 있어요.</p>
    </div>
  );
}
