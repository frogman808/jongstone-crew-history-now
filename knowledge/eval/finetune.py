"""multilingual-e5-small 파인튜닝: npm run finetune

학습 자료: 연출 패턴 전체, eval/train.json · train_hf.json, Higgsfield 원자료의 소개글·프롬프트 문장.
Higgsfield 자료의 학습 사용은 2026-12 답장으로 허용받았다 — 비상업 History Now 캡스톤에 한하며,
이렇게 학습한 모델은 상업적으로 쓰면 안 된다 (knowledge/permission/). eval/test*.json 은 여기서 읽지 않는다.
결과는 data/models/e5-history/ (ONNX 8bit) — 서버가 있으면 이 모델을 먼저 쓴다.
"""
import copy, glob, json, os, random, re, shutil
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
os.environ.setdefault('HF_HOME', str(ROOT / 'data/hf'))

import torch
from transformers import AutoModel, AutoTokenizer
from onnxruntime.quantization import QuantType, quantize_dynamic

NAME, TEMP, BATCH = 'intfloat/multilingual-e5-small', 0.05, 8
GRID = [(epochs, lr) for epochs in (1, 2, 4) for lr in (1e-5, 3e-5)]
OUT = ROOT / 'data/models/e5-history'


def front(path):
    head = re.match(r'^---\n(.*?)\n---', Path(path).read_text(), re.S).group(1)
    out = {}
    for line in head.split('\n'):
        key, value = line.split(':', 1)
        try:
            out[key] = json.loads(value.strip())
        except json.JSONDecodeError:
            out[key] = value.strip()
    return out


patterns = [front(f) for f in sorted(glob.glob(str(ROOT / 'knowledge/patterns/*/*.md')))]
# rag.ts 의 patternText 와 같은 형식이어야 한다
docs = [f"passage: {p['name']}. {p['when_to_use']}. {', '.join(p['mood_tags'])}" for p in patterns]
ids = [p['id'] for p in patterns]
groups = [[j for j, q in enumerate(patterns) if q['category'] == p['category']] for p in patterns]
rows = [(f"query: {r['query']}", ids.index(r['expect'])) for name in ('train', 'train_hf')
        for r in json.loads((ROOT / f'knowledge/eval/{name}.json').read_text()) if r['expect'] in ids]
sentences = len(rows)   # 교차검증은 우리가 쓴 장면 문장으로만 한다. 아래 원자료 쌍은 학습에만 더한다

# 원자료 → 그 자료를 근거로 정리한 패턴: 소개글, 그리고 패턴의 카테고리에 해당하는 프롬프트 문장
KEYS = {'camera': r'camera|handheld|dolly|push|pan\b|orbit|angle|tracking|locked', 'lighting': r'light|lamp|window|shadow|glow|sun|fire|neon',
        'mood': r'mood|atmosphere|quiet|restrained|natural|emotion', 'motion': r'leaves|rain|fall|drift|move|hand|eyes|unravel|dissolve', 'style': r'film|grain|lens'}
material = []
for f in sorted(glob.glob(str(ROOT / 'knowledge/sources/higgsfield/*.md'))):
    if Path(f).name.startswith('_'):
        continue
    text = Path(f).read_text()
    url = re.search(r'^url: (.*)$', text, re.M).group(1)
    desc = text.split('## 소개글\n')[1].split('\n## 프롬프트')[0].strip()
    parts = [x.strip() for x in re.split(r'\n+|(?<=[.;。])\s+', text.split('## 프롬프트 (영상 1개)\n')[1]) if len(x.strip()) > 30]
    for t, p in enumerate(patterns):
        if p['source_type'] != 'higgsfield' or url + ' ' not in p['source_ref']:
            continue
        if len(desc) > 20:
            material.append((f'query: {desc[:300]}', t))
        material += [(f'query: {x[:300]}', t) for x in [x for x in parts if re.search(KEYS[p['category']], x, re.I)][:3]]
rows += material

tokenizer = AutoTokenizer.from_pretrained(NAME)
base = AutoModel.from_pretrained(NAME)
device = 'mps' if torch.backends.mps.is_available() else 'cpu'


def encode(model, texts):
    b = tokenizer(texts, padding=True, truncation=True, max_length=256, return_tensors='pt').to(device)
    hidden = model(**b).last_hidden_state
    mask = b['attention_mask'].unsqueeze(-1)
    return torch.nn.functional.normalize((hidden * mask).sum(1) / mask.sum(1), dim=1)


def train(indices, epochs, lr):
    torch.manual_seed(7)
    rng = random.Random(7)
    model = copy.deepcopy(base).to(device).train()
    model.embeddings.word_embeddings.weight.requires_grad = False   # 자료가 적어 단어 사전은 그대로 둔다
    opt = torch.optim.AdamW([w for w in model.parameters() if w.requires_grad], lr=lr, weight_decay=0.01)
    for _ in range(epochs):
        order = rng.sample(indices, len(indices))
        for start in range(0, len(order), BATCH):
            batch = [rows[i] for i in order[start:start + BATCH]]
            vectors = encode(model, [q for q, _ in batch] + docs)
            q, d = vectors[:len(batch)], vectors[len(batch):]
            # 실제 선택이 카테고리 안에서 이뤄지므로 같은 카테고리끼리만 비교한다
            loss = sum(torch.nn.functional.cross_entropy((q[n] @ d[groups[t]].T / TEMP)[None], torch.tensor([groups[t].index(t)], device=device))
                       for n, (_, t) in enumerate(batch)) / len(batch)
            opt.zero_grad()
            loss.backward()
            opt.step()
    return model.eval()


@torch.no_grad()
def correct(model, indices):
    q, d = encode(model, [rows[i][0] for i in indices]), encode(model, docs)
    return sum(int(groups[rows[i][1]][int((q[n] @ d[groups[rows[i][1]]].T).argmax())] == rows[i][1]) for n, i in enumerate(indices))


everything = list(range(sentences))
extra = list(range(sentences, len(rows)))
print(f'패턴 {len(patterns)}개 · 장면 문장 {sentences}개 · 원자료 쌍 {len(extra)}개', flush=True)
before = correct(copy.deepcopy(base).to(device).eval(), everything)
best = (-1, GRID[0])
for epochs, lr in GRID:
    score = sum(correct(train([i for i in everything if i % 6 != f] + extra, epochs, lr), [i for i in everything if i % 6 == f]) for f in range(6))
    print(f'  epochs={epochs} lr={lr:g}  교차검증 {score}/{sentences}', flush=True)
    if score > best[0]:
        best = (score, (epochs, lr))
print(f'교차검증: 파인튜닝 전 {before}/{sentences} → 후 {best[0]}/{sentences}  (epochs={best[1][0]}, lr={best[1][1]:g})')

model = train(everything + extra, *best[1])
# 점수 기준: 학습 문장의 정답 점수 최솟값 바로 아래
with torch.no_grad():
    q, d = encode(model, [r[0] for r in rows[:sentences]]), encode(model, docs)
    floor = min(float(q[i] @ d[t]) for i, (_, t) in enumerate(rows[:sentences])) - 0.01
print(f'학습 문장 {correct(model, everything)}/{sentences} · 점수 기준 {floor:.3f}')

# ONNX(8bit)로 내보내 Node 에서 쓴다
shutil.rmtree(OUT, ignore_errors=True)
(OUT / 'onnx').mkdir(parents=True)
model = model.to('cpu')


class Wrapped(torch.nn.Module):
    def __init__(self, m):
        super().__init__()
        self.m = m

    def forward(self, input_ids, attention_mask, token_type_ids):
        return self.m(input_ids=input_ids, attention_mask=attention_mask, token_type_ids=token_type_ids).last_hidden_state


names = ['input_ids', 'attention_mask', 'token_type_ids']
sample = tokenizer(['query: 위화도 회군', 'passage: 대군의 방향 전환'], padding=True, return_tensors='pt')
example = (sample['input_ids'], sample['attention_mask'], torch.zeros_like(sample['input_ids']))
full = OUT / 'onnx/model.onnx'
torch.onnx.export(Wrapped(model).eval(), example, str(full), input_names=names, output_names=['last_hidden_state'],
                  dynamic_axes={n: {0: 'batch', 1: 'tokens'} for n in names + ['last_hidden_state']}, opset_version=17, dynamo=False)
quantize_dynamic(str(full), str(OUT / 'onnx/model_quantized.onnx'), weight_type=QuantType.QInt8)
full.unlink()
for f in ('config.json', 'tokenizer.json', 'tokenizer_config.json'):
    shutil.copy(ROOT / 'data/models/Xenova/multilingual-e5-small' / f, OUT / f)
(OUT / 'meta.json').write_text(json.dumps({'base': NAME, 'min_score': round(floor, 3), 'cv_before': before, 'cv_after': best[0], 'epochs': best[1][0], 'lr': best[1][1], 'train_sentences': sentences, 'material_pairs': len(extra), 'patterns': len(patterns), 'higgsfield': True, 'noncommercial_only': True}))
print('저장:', OUT)
