// Lemo-Opuscar 모션그래픽 스타일 카탈로그 (66종)
//   STYLE.md / DIRECTOR.md 는 lemomo-ai/lemo-opuscar (MIT)에서 가져온 원문이다. 같은 폴더의 README.md 참고.
//   여기서는 한국어 이름·분류와 "역사 영상에 어울리는 정도"만 덧붙인다.
import fs from 'node:fs';
import path from 'node:path';

const DIR = path.join(import.meta.dirname, 'styles');

// slug → [한국어 이름, 한 줄 설명]
const KO: Record<string, [string, string]> = {
  'archive-lighttable': ['기록 라이트테이블', '사료 사진·문서를 확대경으로 들여다보며 근거를 대조'],
  'art-deco': ['아르데코', '금빛 기하 무늬의 고급스러운 장식 스타일'],
  'ascii-crt': ['ASCII·CRT 터미널', '초록 글자가 흐르는 옛 모니터 화면'],
  'backrooms': ['백룸 파운드 푸티지', '낡은 캠코더로 찍은 듯한 기묘한 공간'],
  'blueprint': ['청사진', '파란 도면 위에 선이 그려지는 설계도 스타일'],
  'brick-toy': ['블록 장난감', '조립 블록으로 만든 세계'],
  'briefing-board': ['브리핑 보드', '옵션을 비교해 보여 주는 공학 브리핑 판'],
  'caption-news': ['자막 뉴스', '소리 없이도 이해되는 큰 자막 중심 뉴스 숏폼'],
  'cel-anime-80s': ['80년대 셀 애니', '레트로 셀 애니메이션 화면'],
  'chalkboard': ['칠판 분필', '분필이 글씨를 써 내려가는 수업 칠판'],
  'circuit-board': ['회로 기판', '구리 회로 선을 따라 전류가 흐르는 지도'],
  'city-symphony': ['타임랩스 심포니', '빛의 흐름과 리듬 편집의 도시 영상'],
  'countdown': ['라이브 카운트다운', '여러 칸이 하나로 합쳐지는 분할 화면'],
  'crayon-book': ['크레용 그림책', '아이가 그린 듯한 크레용 그림책'],
  'dark-keynote': ['다크 테크 키노트', '어두운 배경의 제품 발표 스타일'],
  'data-physical': ['데이터 실물화', '숫자를 실제 물체의 양으로 보여 주기'],
  'dataviz': ['데이터 스토리텔링', '차트와 숫자가 이야기를 끌고 가는 스타일'],
  'desktop-flythrough': ['데스크톱 플라이스루', '책상 위 앱 카드 사이를 날아가는 카메라'],
  'engraving': ['동판화', '조각칼로 새겨지는 박물지 도판'],
  'game-show': ['게임쇼 플랫', '경쾌한 퀴즈쇼 연출'],
  'glass-product': ['유리 질감 제품', '유리 재질의 제품 렌더'],
  'halftone-dossier': ['하프톤 도시에', '인쇄 망점 질감의 서류철'],
  'hd-2d': ['HD-2D 도트 입체', '도트 인물과 입체 배경을 섞은 게임 화면'],
  'hologram-hud': ['SF 홀로그램 HUD', '허공에 뜬 홀로그램 인터페이스'],
  'impasto': ['유화 임파스토', '두꺼운 붓 자국의 유화'],
  'ink-wash': ['수묵화', '먹의 번짐과 여백의 동양화'],
  'iso-infographic': ['아이소메트릭 인포그래픽', '입체 도식으로 과정을 설명'],
  'isometric-picture-book': ['아이소메트릭 그림책', '입체 그림책 속에서 규칙을 보여 주기'],
  'kino-montage': ['구성주의 몽타주', '사진과 자료를 리듬 있게 쌓는 기록 편집'],
  'lidar-survey': ['라이다 측량', '점구름으로 유적·지형을 훑는 측량 영상'],
  'living-screencast': ['살아 있는 화면 녹화', '앱 화면이 스스로 움직이는 튜토리얼'],
  'lowpoly-island': ['로우폴리 섬', '각진 면으로 만든 작은 섬 세계'],
  'memphis-diorama': ['멤피스 디오라마', '알록달록한 멤피스 풍 미니어처'],
  'microgame': ['마이크로게임', '짧은 게임 조각이 연달아 터지는 연출'],
  'microscope': ['현미경 이야기', '현미경 속 세계로 확대'],
  'midcentury-toon': ['50년대 만화', '납작한 미드센추리 카툰'],
  'news-package': ['방송 뉴스 패키지', '방송 뉴스 그래픽과 자막 바'],
  'newsreel': ['1920년대 뉴스릴', '흑백 필름 질감의 옛 뉴스 영화'],
  'one-line': ['한 줄 드로잉', '선 하나로 이어 그리는 미니멀 그림'],
  'paper-lantern': ['종이 조각 라이트박스', '빛이 비치는 겹겹의 종이 조각'],
  'paper-popup': ['팝업북', '펼치면 솟아나는 종이 입체북'],
  'papercut-red': ['붉은 종이 오리기', '창호 무늬 같은 붉은 종이 공예'],
  'pictogram-motion': ['픽토그램 모션', '단순한 픽토그램이 움직이는 안내 영상'],
  'pixel-rpg': ['16비트 픽셀 RPG', '옛 RPG 도트 화면'],
  'printed-long-take': ['인쇄 롱테이크', '스크래치보드 판화풍 한 컷 이동'],
  'risograph': ['리소그래프', '두 도 잉크가 어긋나 찍힌 인쇄물'],
  'rubber-hose': ['1930년대 고무호스 만화', '흐물흐물 움직이는 옛날 카툰'],
  'satellite-briefing': ['위성 브리핑', '위성 영상 위에 짚어 주는 지리 브리핑'],
  'scifi-toon': ['SF 시트콤 툰', '밝은 SF 시트콤풍 만화'],
  'shadow-puppet': ['그림자극', '창호지 뒤에서 움직이는 그림자 인형'],
  'silent-film': ['1920년대 무성영화', '자막 카드가 끼어드는 흑백 무성영화'],
  'silkscreen-poster': ['실크스크린 여행 포스터', '색면이 겹친 여행 포스터'],
  'spy-titles': ['60년대 스파이 타이틀', '실루엣과 큰 글자의 오프닝 시퀀스'],
  'stained-glass': ['스테인드글라스', '유리 조각에 빛이 드는 성당 창'],
  'swiss-motion': ['스위스 모션 타이포', '격자와 한 가지 강조색의 타이포 모션'],
  'teardown': ['분해 조립도', '부품이 펼쳐지는 분해도'],
  'telestrator': ['텔레스트레이터', '화면 위에 선을 그어 장면을 분석'],
  'tilt-shift': ['틸트시프트 미니어처', '축소 모형처럼 보이는 도시'],
  'transit-map': ['노선도 연표', '노선도가 시간에 따라 자라는 연표형 지도'],
  'ukiyoe': ['우키요에', '목판 인쇄풍 풍경화'],
  'urban-sketch': ['펜 스케치 담채', '펜선에 담채를 얹은 거리 스케치'],
  'visual-investigation': ['시각 조사', '여러 자료를 한 시간축에 겹쳐 사건을 재구성'],
  'watercolor': ['수채 붓', '물감이 번지는 수채화'],
  'white-model': ['화이트 모델 프로젝션', '흰 모형 위에 자료를 비추기'],
  'whiteboard': ['화이트보드 설명', '마커로 그리며 개념을 설명'],
  'woodcut': ['목판화', '칼자국이 살아 있는 목판 인쇄'],
};

const CATEGORY_KO: Record<string, string> = {
  'Edit & Documentary': '편집·다큐', 'Evidence Films': '근거 기반 영상', 'Hand-drawn & Painting': '손그림·회화',
  'East Asian Traditions': '동양 전통', 'Print & Printmaking': '인쇄·판화', 'Graphic & Type': '그래픽·타이포',
  'Information & Keynote': '정보·발표', 'Cartoon & Anime': '만화·애니', 'Games': '게임', 'Cinema & Eras': '영화·시대',
  'Materials & 3D': '질감·3D',
};
const CATEGORY_ORDER = Object.keys(CATEGORY_KO);

// 역사 교육 영상에 어울리고 HTML+GSAP(2D)로 구현하기 쉬운 것 — 팀의 판단
const RECOMMENDED = new Set(['archive-lighttable', 'visual-investigation', 'newsreel', 'kino-montage', 'caption-news', 'chalkboard',
  'whiteboard', 'transit-map', 'woodcut', 'engraving', 'ink-wash', 'dataviz', 'swiss-motion', 'silent-film']);

export interface MgStyle { slug: string; name: string; desc: string; en: string; category: string; categoryEn: string; recommended: boolean; thumb: string; uses: string[] }

let cache: MgStyle[] | null = null;
export function listMgStyles(): MgStyle[] {
  if (cache) return cache;
  const out: MgStyle[] = [];
  for (const slug of fs.readdirSync(DIR).sort()) {
    const f = path.join(DIR, slug, 'style.json');
    if (!fs.existsSync(f)) continue;
    const j = JSON.parse(fs.readFileSync(f, 'utf8'));
    const [name, desc] = KO[slug] || [j.en, j.line];
    out.push({ slug, name, desc, en: j.en, category: CATEGORY_KO[j.category_en] || j.category_en, categoryEn: j.category_en,
      recommended: RECOMMENDED.has(slug), thumb: `/mg/${slug}.jpg`, uses: j.uses || [] });
  }
  out.sort((a, b) => CATEGORY_ORDER.indexOf(a.categoryEn) - CATEGORY_ORDER.indexOf(b.categoryEn) || a.slug.localeCompare(b.slug));
  return (cache = out);
}
export const mgSlugs = () => listMgStyles().map(s => s.slug);
export const mgStyle = (slug: string | null | undefined) => (slug ? listMgStyles().find(s => s.slug === slug) : undefined);
// 프로젝트가 고른 스타일 목록 (mg_styles 가 없으면 단일 mg_style)
export function projectMgSlugs(p: { mg_style?: string | null; mg_styles?: string | null }): string[] {
  const all = new Set(mgSlugs());
  const list = (p.mg_styles || '').split(',').map(x => x.trim()).filter(x => all.has(x));
  const uniq = [...new Set(list)];
  return uniq.length ? uniq : p.mg_style && all.has(p.mg_style) ? [p.mg_style] : [];
}
// 씬에 배정된 스타일 (목록 안에 있는 것만 인정, 아니면 프로젝트 기본)
export function sceneMgStyle(p: { mg_style?: string | null; mg_styles?: string | null }, scene?: { mg_style?: string | null }) {
  const list = projectMgSlugs(p);
  return mgStyle(scene?.mg_style && list.includes(scene.mg_style) ? scene.mg_style : list[0]);
}
export const readStyleMd = (slug: string) => fs.readFileSync(path.join(DIR, slug, 'STYLE.md'), 'utf8');
export const readDirectorMd = () => fs.readFileSync(path.join(DIR, '..', 'DIRECTOR.md'), 'utf8');
