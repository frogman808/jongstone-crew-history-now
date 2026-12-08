import { useEffect, useRef, useState } from 'react';
import '../landing.css';

// 서비스 소개 화면 — 로그인 전에 처음 보이는 페이지 (#/ 비로그인, #/welcome 로그인 후에도 열람 가능)
const MANIFESTO = '교과서 속 사건을 영상으로 만들려면 대본, 목소리, 화면, 편집까지 사람이 며칠씩 매달려야 했습니다. 종스톤크루는 주제 한 줄이면 기획부터 영상까지 이어지는 스튜디오, 히스토리 나우를 만들었습니다.';

const STEPS = [
  { n: '01', t: '기획', k: 'Plan', d: '주제와 길이를 정하고 사료·사진을 올리면, Claude가 사료를 읽고 장면 구성, 대본, 화면 연출을 씁니다. 씬마다 인용한 근거 문장은 사료 원문과 글자 단위로 대조합니다.', tags: ['사료 근거 대조', '장면 구성', '대본'] },
  { n: '02', t: '목소리', k: 'Voice', d: '대본을 장면마다 나눠 TTS로 읽히고, 음성 길이에 맞춰 장면 길이를 자동으로 맞춥니다.', tags: ['TTS 나레이션', '길이 자동 맞춤', '자막'] },
  { n: '03', t: '영상', k: 'Visual', d: '장면의 약 80%는 모션그래픽으로, 나머지 약 20%는 AI 영상 모델로 만들어 비용과 완성도를 함께 챙깁니다.', tags: ['모션그래픽 66종 스타일', 'AI 실사·애니풍', '립싱크'] },
  { n: '04', t: '내보내기', k: 'Export', d: '완성된 장면은 에디터에서 다듬고, FFmpeg로 자막과 음성을 합쳐 하나의 mp4로 내보냅니다.', tags: ['타임라인 에디터', '자막 합성', 'mp4'] },
];

const STYLES = ['수묵화', '칠판 분필', '인쇄 롱테이크', '목판화', '우키요에', '스테인드글라스', '종이 컷아웃', '수채화', '무성영화', '뉴스릴', '그림자극', '청사진', '동판화', '종이 등불'];

const FAQ = [
  ['어떤 영상을 만들 수 있나요?', '한국사·세계사 같은 역사 교육 영상입니다. 주제, 길이, 시청 대상을 정하면 장면 구성부터 나레이션, 화면까지 한 번에 만들어 줍니다.'],
  ['영상은 전부 AI 영상 모델로 만드나요?', '아닙니다. 기본값은 모션그래픽 약 80%, AI 영상 약 20%입니다. 지도, 연표, 문서 같은 장면은 모션그래픽이 더 정확하고 저렴하며, 인물이 나오는 장면만 AI 영상 모델을 씁니다.'],
  ['AI가 만든 역사 내용은 믿을 수 있나요?', '사료 원문을 근거로 쓰고, 씬마다 AI가 인용한 근거 문장을 원문과 글자 단위로 대조합니다. 원문에서 찾지 못한 문장에는 경고가 표시됩니다. 대본은 기획 화면에서 직접 고칠 수 있습니다.'],
  ['비용은 어떻게 관리하나요?', '화면 위 크레딧 바에서 사용량을 볼 수 있고, 관리자는 사용자별 사용량을 확인합니다.'],
  ['누가 쓸 수 있나요?', '사용자별 계정으로 로그인합니다. 관리자가 계정을 만들어 주거나, 설정에 따라 직접 가입할 수 있습니다.'],
];

export function Landing({ authed, onStart }: { authed: boolean; onStart: () => void }) {
  const root = useRef<HTMLDivElement>(null);
  const manifesto = useRef<HTMLElement>(null);
  const [open, setOpen] = useState(0);
  const [stuck, setStuck] = useState(false);

  useEffect(() => {
    const el = root.current!;
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
    // 등장 애니메이션
    const io = new IntersectionObserver(es => es.forEach(e => { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } }), { threshold: 0.15 });
    el.querySelectorAll('.rv').forEach(n => io.observe(n));
    // 스크롤 연동: 선언문 단어 채움, 히어로 시차
    const words = [...el.querySelectorAll<HTMLElement>('.mf-w')];
    let raf = 0;
    const tick = () => {
      raf = 0;
      const sy = el.scrollTop;
      el.style.setProperty('--sy', String(Math.min(sy, 900)));
      setStuck(sy > 40);
      const m = manifesto.current;
      if (m) {
        const r = m.getBoundingClientRect(), h = r.height - innerHeight;
        const p = reduce ? 1 : Math.min(1, Math.max(0, -r.top / Math.max(1, h)));
        const upto = p * (words.length + 2);
        words.forEach((w, i) => w.classList.toggle('on', i < upto));
      }
    };
    const on = () => { if (!raf) raf = requestAnimationFrame(tick); };
    el.addEventListener('scroll', on, { passive: true }); addEventListener('resize', on); tick();
    return () => { io.disconnect(); el.removeEventListener('scroll', on); removeEventListener('resize', on); cancelAnimationFrame(raf); };
  }, []);

  const jump = (id: string) => (e: React.MouseEvent) => { e.preventDefault(); root.current?.querySelector('#' + id)?.scrollIntoView({ behavior: 'smooth' }); };

  return (
    <div className="lp" ref={root}>
      <nav className={`lp-nav ${stuck ? 'stuck' : ''}`}>
        <a className="lp-logo" href="#/welcome" onClick={e => { e.preventDefault(); root.current?.scrollTo({ top: 0, behavior: 'smooth' }); }}><img src="/logo.png" alt="" />히스토리 나우</a>
        <div className="lp-links">
          <a href="#flow" onClick={jump('flow')}>제작 과정</a>
          <a href="#modes" onClick={jump('modes')}>영상 방식</a>
          <a href="#why" onClick={jump('why')}>왜 이 서비스</a>
          <a href="#faq" onClick={jump('faq')}>질문</a>
        </div>
        <button className="lp-pill lp-pill-dark" onClick={onStart}>{authed ? '스튜디오 열기' : '로그인'}<i>→</i></button>
      </nav>

      {/* ── 히어로 ── */}
      <header className="lp-hero">
        <div className="hero-left">
          <div className="hero-top">
            <span className="chip"><span className="dot" />History Now</span>
            <span className="chip">팀 종스톤크루 · 캡스톤디자인</span>
          </div>
          <h1 className="hero-title">
            <span className="line"><span>역사를,</span></span>
            <span className="line"><span className="accent">영상으로.</span></span>
          </h1>
          <p className="hero-sub">주제 한 줄이면 대본, 목소리, 화면, 편집까지.<br /><b>히스토리 나우</b>는 AI 역사 교육 영상을 처음부터 끝까지 만들어 주는 스튜디오입니다.</p>
          <div className="hero-cta">
            <button className="lp-pill lp-pill-lg lp-pill-dark" onClick={onStart}>{authed ? '스튜디오 열기' : '시작하기'}<i>→</i></button>
            <a className="lp-pill lp-pill-lg lp-pill-light" href="#flow" onClick={jump('flow')}>어떻게 만드나요</a>
          </div>
        </div>
        <div className="bento" aria-hidden>
          <div className="bt bt-grad">
            <span className="bt-label">제작 진행</span>
            <b className="bt-num">72<small>%</small></b>
            <div className="bars">{[30, 52, 40, 68, 46, 80, 58, 90, 64, 74, 50, 86].map((h, i) => <i key={i} style={{ ['--h' as any]: `${h}%`, ['--d' as any]: `${i * 90}ms` }} />)}</div>
            <em>장면 4개 · 모션그래픽 80%</em>
          </div>
          <div className="bt">
            <span className="bt-label">사료 근거 대조</span>
            <b className="bt-num">12<small>/12</small></b>
            <div className="meter"><u /></div>
            <em>원문과 일치</em>
          </div>
          <div className="bt bt-wide">
            <span className="bt-label">장면 · 훈민정음 창제</span>
            {['세종의 고민', '집현전 학자들', '창제 원리', '반포'].map((t, i) => (
              <div key={t} className={`row-scene s${i}`}><span>{`0${i + 1}`}</span><b>{t}</b><div className="meter"><u /></div></div>
            ))}
          </div>
          <div className="bt bt-dark">
            <span className="bt-label">Up next</span>
            <b>내보내기 · mp4</b>
            <span className="bt-start">Start</span>
          </div>
          <p className="bento-cap">화면은 예시입니다</p>
        </div>
      </header>

      {/* ── 선언문 (스크롤하면 글자가 채워짐) ── */}
      <section className="lp-mf" ref={manifesto}>
        <div className="mf-stick">
          <span className="eyebrow">Why we built this</span>
          <p className="mf-text">{MANIFESTO.split(' ').map((w, i) => <span key={i} className="mf-w">{w} </span>)}</p>
        </div>
      </section>

      {/* ── 제작 과정 (카드가 겹쳐 쌓임) ── */}
      <section className="lp-flow" id="flow">
        <div className="flow-head rv"><span className="eyebrow">How it works</span><h2>한 줄에서 mp4까지<br />네 단계.</h2></div>
        <div className="flow-stack">
          {STEPS.map((s, i) => (
            <article key={s.n} className={`flow-card c${i}`} style={{ ['--i' as any]: i }}>
              <div className="fc-num">{s.n}</div>
              <div className="fc-body">
                <span className="fc-k">{s.k}</span>
                <h3>{s.t}</h3>
                <p>{s.d}</p>
                <div className="fc-tags">{s.tags.map(t => <span key={t}>{t}</span>)}</div>
              </div>
              <div className="fc-art" aria-hidden><span>{s.t}</span></div>
            </article>
          ))}
        </div>
      </section>

      {/* ── 영상 방식: 모션그래픽 80 / AI 영상 20 ── */}
      <section className="lp-modes" id="modes">
        <div className="rv modes-head"><span className="eyebrow light">Two engines</span><h2>모션그래픽 8,<br />AI 영상 2.</h2></div>
        <div className="modes-grid">
          <div className="mode big rv">
            <div className="ratio"><b>80<small>%</small></b><span>모션그래픽</span></div>
            <p>HTML과 GSAP으로 한 프레임씩 그려 mp4로 뽑습니다. 지도, 연표, 문서, 글자 연출처럼 <em>정확해야 하는 장면</em>을 맡습니다. 66종의 스타일에서 영상 분위기를 고를 수 있습니다.</p>
          </div>
          <div className="mode rv">
            <div className="ratio"><b>20<small>%</small></b><span>AI 영상</span></div>
            <p>인물이 움직이거나 분위기가 필요한 장면에 Seedance와 Runway를 씁니다. 실사, 애니메이션풍 같은 화면 스타일을 따로 고릅니다.</p>
          </div>
        </div>
        <div className="marquee" aria-hidden>
          <div className="mq-track">{[...STYLES, ...STYLES].map((s, i) => <span key={i}>{s}</span>)}</div>
        </div>
      </section>

      {/* ── 왜 이 서비스 ── */}
      <section className="lp-why" id="why">
        <div className="rv"><span className="eyebrow">Why it matters</span><h2>외주는 비싸고,<br />오래 걸리고,<br />고치기 어렵습니다.</h2></div>
        <div className="why-grid">
          {[
            ['시간', '며칠 걸리던 기획·제작·편집을 한 흐름으로 묶어, 주제를 넣으면 대본부터 영상까지 이어서 만듭니다.'],
            ['비용', '모든 장면에 AI 영상을 쓰지 않고 모션그래픽을 중심에 둬서 생성 비용을 낮춥니다.'],
            ['수정', '대본을 직접 고쳐 적용하고, 실패하거나 끝나지 않은 단계만 이어서 재개합니다. 완성 후에는 에디터에서 다듬습니다.'],
            ['관리', '사용자별 계정과 크레딧 사용량을 한눈에 보고, 관리자는 계정을 직접 만듭니다.'],
          ].map(([t, d], i) => (
            <div key={t} className="why-card rv" style={{ ['--d' as any]: `${i * 80}ms` }}>
              <span className="why-i">0{i + 1}</span><h4>{t}</h4><p>{d}</p>
            </div>
          ))}
        </div>
      </section>

      {/* ── FAQ ── */}
      <section className="lp-faq" id="faq">
        <h2 className="rv">자주 묻는 질문</h2>
        <div className="faq-list">
          {FAQ.map(([q, a], i) => (
            <div key={q} className={`faq ${open === i ? 'open' : ''}`}>
              <button onClick={() => setOpen(open === i ? -1 : i)}><span>{q}</span><i>{open === i ? '−' : '+'}</i></button>
              <div className="faq-a"><p>{a}</p></div>
            </div>
          ))}
        </div>
      </section>

      {/* ── 마무리 ── */}
      <section className="lp-end">
        <img className="end-logo rv" src="/logo.png" alt="" />
        <h2 className="rv">역사가 영상이 되는<br />가장 빠른 길.</h2>
        <button className="lp-pill lp-pill-lg lp-pill-dark rv" onClick={onStart}>{authed ? '스튜디오 열기' : '지금 시작하기'}<i>→</i></button>
        <footer>© 2026 히스토리 나우 (History Now) · 팀 종스톤크루 · AI 역사 교육 영상 자동 제작 플랫폼</footer>
      </section>
    </div>
  );
}
