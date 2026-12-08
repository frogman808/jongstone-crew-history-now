// 스타일 프리셋 (캐주얼 / 실사 / 애니메이션)
// 같은 사료라도 프리셋에 따라 ① 대본 말투 ② 영상 프롬프트 Style·Constraints ③ 생성 실패 시 우회 전략이 갈린다.
export type StyleId = 'casual' | 'real' | 'anime';

export interface StylePreset {
  id: StyleId; name: string; desc: string;
  scriptTone: string;            // 대본 생성 프롬프트에 들어가는 말투·구성 지침 (한국어)
  visualStyle: string;           // Seedance Style 블록 (영어)
  constraints: string;           // Seedance Constraints 블록에 추가 (영어)
  personFallback: string;        // 인물 사진이 모더레이션에 걸렸을 때 인물을 글로 대신 묘사하는 방식 (영어)
  kenBurnsTint: string;          // 오프라인/절약 모드 사진 모션의 색 보정 (ffmpeg eq 필터)
}

export const STYLES: Record<StyleId, StylePreset> = {
  casual: {
    id: 'casual', name: '캐주얼', desc: '밝고 친근한 설명형 — 초등·입문용',
    scriptTone: '친근한 해요체. 쉬운 단어를 쓰고, 어려운 용어는 바로 풀어서 설명. 시청자에게 질문을 던지며 호기심을 끌고, 한 문장은 짧게. 장난스럽지만 사실을 왜곡하지 않는다.',
    visualStyle: 'Bright, friendly educational explainer look: soft stylized 3D storybook rendering with gentle rounded forms, warm saturated palette, clean simple compositions with one clear focal subject, soft even daylight. Slow, gentle camera moves only.',
    constraints: 'Keep the stylized storybook look consistent across the whole shot — no switch to photorealism. Characters stay friendly and non-threatening; no gore or violence on screen.',
    personFallback: 'Depict the historical person as a friendly stylized storybook character (not a real-person likeness) wearing the period costume described',
    kenBurnsTint: 'eq=saturation=1.25:brightness=0.03',
  },
  real: {
    id: 'real', name: '실사', desc: '다큐멘터리 재연 — 중고등·일반용',
    scriptTone: '차분한 다큐멘터리 내레이션. 합쇼체(~습니다) 또는 해라체(~했다) 중 하나로 통일. 연도·인물·장소를 정확히 밝히고, 장면을 눈앞에 그리듯 묘사하되 과장하지 않는다.',
    visualStyle: 'Photorealistic historical documentary reenactment, cinematic 35mm film look, natural motivated lighting (window light, candles, overcast daylight), muted period-accurate color palette, shallow depth of field. Slow deliberate camera work.',
    constraints: 'Fully photorealistic throughout — no cartoon, no 3D render look, no anachronistic objects, modern clothing, eyeglasses, zippers, plastic or electric lighting. Period costume, architecture and props must match the references exactly.',
    personFallback: 'Depict an anonymous adult of the period (no specific real-person likeness), seen at a respectful distance or partly from behind, wearing the period costume described',
    kenBurnsTint: 'eq=saturation=0.85:contrast=1.05',
  },
  anime: {
    id: 'anime', name: '애니메이션', desc: '2D 셀 애니메이션 — 몰입형 스토리텔링',
    scriptTone: '극적인 스토리텔링. 인물의 감정과 선택에 초점을 맞추고, 인물 시점 대사를 적극 활용. 해요체 또는 해라체로 통일하되 사실 관계는 사료 그대로.',
    visualStyle: 'Hand-drawn 2D cel animation in a Korean/Japanese animated film style: clean line art, painterly watercolor backgrounds, expressive but grounded character acting, cinematic framing with soft rim light.',
    constraints: 'Keep the 2D hand-drawn animation style for the full duration — no photorealism, no 3D CG look. Costume colors and silhouettes must still follow the references.',
    personFallback: 'Depict the historical person as an original 2D animated character design (not a real-person likeness) wearing the period costume described',
    kenBurnsTint: 'eq=saturation=1.15:contrast=1.08',
  },
};

export const AUDIENCE_KO: Record<string, string> = {
  elementary: '초등학생 (어려운 한자어 최소화)', middle: '중·고등학생', general: '일반 성인·박물관 관람객',
};

export const styleOf = (id: string): StylePreset => STYLES[(id as StyleId)] || STYLES.real;
