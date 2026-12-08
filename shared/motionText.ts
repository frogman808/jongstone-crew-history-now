// 모션그래픽 코드에서 화면에 보이는 글자만 뽑고, 고친 글자만 제자리에 끼워 넣는다 (나머지 코드는 한 글자도 바꾸지 않는다)

export interface TextPart { start: number; end: number; text: string }
export interface TextField {
  label: string;            // 가장 가까운 id (없으면 class·태그)
  value: string;            // 지금 글자
  parts: TextPart[];        // 코드 안의 위치. 한 글자씩 쪼갠 제목은 여러 조각이 한 칸이 된다
  quote?: string;           // 스크립트 문자열이면 따옴표 종류
}

interface Open { tag: string; id: string; cls: string; uid: number }

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', middot: '·', ndash: '–', mdash: '—', hellip: '…', rarr: '→', larr: '←' };
const decode = (s: string) => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) =>
  e[0] === '#' ? String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : +e.slice(1)) : NAMED[e.toLowerCase()] ?? m);
const encodeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/ /g, '&nbsp;');
const decodeJs = (s: string) => s.replace(/\\(n|.)/g, (_, c) => c === 'n' ? '\n' : c);
const encodeJs = (s: string, quote: string) => {
  let out = s.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').split(quote).join('\\' + quote).replace(/<\//g, '<\\/');
  if (quote === '`') out = out.replace(/\$\{/g, '\\${');
  return out;
};

const TOKEN = /<!--[\s\S]*?-->|<(script|style)\b[^>]*>([\s\S]*?)<\/\1\s*>|<\/?[a-zA-Z](?:[^>"']|"[^"]*"|'[^']*')*>/g;

export function extractTexts(html: string): TextField[] {
  const from = Math.max(0, html.search(/<body\b/i));
  const stack: Open[] = [];
  const fields: TextField[] = [];
  let uid = 0, last = from;
  let prev: { field: TextField; box: number; cls: string | null } | null = null;
  const labelOf = (skipSpan: boolean) => {
    for (let i = stack.length - 1; i >= 0; i--) if (stack[i].id) return '#' + stack[i].id;
    const top = stack[stack.length - (skipSpan ? 2 : 1)];
    return top ? (top.cls ? '.' + top.cls.split(/\s+/)[0] : top.tag) : '글자';
  };
  const addText = (start: number, end: number) => {
    const raw = html.slice(start, end);
    const trimmed = raw.trim();
    if (!trimmed) return;
    const a = start + raw.indexOf(trimmed), b = a + trimmed.length;
    const part = { start: a, end: b, text: decode(trimmed) };
    const top = stack[stack.length - 1];
    const inSpan = top?.tag === 'span' || top?.tag === 'tspan';
    const box = (inSpan ? stack[stack.length - 2]?.uid : top?.uid) ?? -1;
    const cls = inSpan ? top.cls : null;
    // 공백 없이 span 태그만 사이에 둔 조각은 한 단어다 (한 글자씩 쪼갠 제목, 단어 속 강조 글자)
    if (prev && prev.box === box && (prev.cls === null || cls === null || prev.cls === cls)) {
      const lastPart = prev.field.parts[prev.field.parts.length - 1];
      const n = [...part.text].length, m = [...lastPart.text].length;
      if (/^(<\/?(span|tspan)\b[^>]*>)+$/.test(html.slice(lastPart.end, a)) && Math.min(n, m) === 1 && Math.max(n, m) <= 3) {
        prev.field.parts.push(part); prev.field.value += part.text; prev.cls = cls;
        return;
      }
    }
    const field: TextField = { label: labelOf(inSpan), value: part.text, parts: [part] };
    fields.push(field);
    prev = { field, box, cls };
  };

  TOKEN.lastIndex = from;
  for (let m = TOKEN.exec(html); m; m = TOKEN.exec(html)) {
    addText(last, m.index);
    last = TOKEN.lastIndex;
    const tok = m[0];
    if (tok.startsWith('<!--')) continue;
    if (m[1]) {
      prev = null;
      if (m[1].toLowerCase() !== 'script') continue;
      // 스크립트가 화면에 써 넣는 한글·한자 문자열 (주석은 건너뛴다)
      const base = m.index + tok.indexOf('>') + 1;
      const JS = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|(["'`])((?:\\.|(?!\1)[^\\\n])*)\1/g;
      for (let s = JS.exec(m[2]); s; s = JS.exec(m[2])) {
        if (!s[1] || !/[가-힣一-鿿]/.test(s[2]) || s[2].includes('${')) continue;
        const a = base + s.index + 1, text = decodeJs(s[2]);
        fields.push({ label: '스크립트', value: text, parts: [{ start: a, end: a + s[2].length, text }], quote: s[1] });
      }
      continue;
    }
    const tag = /^<\/?([a-zA-Z][\w:-]*)/.exec(tok)![1].toLowerCase();
    if (tok[1] === '/') {
      const i = stack.map(o => o.tag).lastIndexOf(tag);
      if (i >= 0) stack.length = i;
    } else if (!VOID.has(tag) && !tok.endsWith('/>')) {
      stack.push({ tag, id: /\sid\s*=\s*["']([^"']+)["']/.exec(tok)?.[1] ?? '', cls: /\sclass\s*=\s*["']([^"']+)["']/.exec(tok)?.[1] ?? '', uid: ++uid });
    }
  }
  return fields;
}

/** values[i] 가 fields[i].value 와 다를 때만 그 자리를 바꾼다 */
export function applyTexts(html: string, fields: TextField[], values: Record<number, string>): string {
  const edits: { start: number; end: number; text: string }[] = [];
  fields.forEach((f, i) => {
    const v = values[i];
    if (v === undefined || v === f.value) return;
    const chars = [...v];
    let used = 0;
    f.parts.forEach((p, k) => {
      // 쪼갠 제목은 원래 조각 길이만큼 나눠 담고, 남는 글자는 마지막 조각에 붙인다
      const n = k === f.parts.length - 1 ? chars.length - used : [...p.text].length;
      const piece = chars.slice(used, used + Math.max(0, n)).join('');
      used += Math.max(0, n);
      edits.push({ start: p.start, end: p.end, text: f.quote ? encodeJs(piece, f.quote) : encodeHtml(piece) });
    });
  });
  return edits.sort((a, b) => b.start - a.start).reduce((s, e) => s.slice(0, e.start) + e.text + s.slice(e.end), html);
}
