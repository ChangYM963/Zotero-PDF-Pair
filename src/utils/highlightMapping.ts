import { matchSelection, type Glossary } from "./highlightPhrase";
type Rect = number[];
type Glyph = {
  c?: string;
  u?: string;
  inlineRect?: Rect;
  rect?: Rect;
  lineBreakAfter?: boolean;
  paragraphBreakAfter?: boolean;
  spaceAfter?: boolean;
  ignorable?: boolean;
};
export type TextPage = { chars: Glyph[]; view: Rect };
export type Word = {
  s: string;
  r: Rect;
  index: number;
  endLine: boolean;
  endPara: boolean;
  space: boolean;
};
type Block = { words: Word[]; r: Rect };

const union = (a: Rect, b: Rect) => [
  Math.min(a[0], b[0]),
  Math.min(a[1], b[1]),
  Math.max(a[2], b[2]),
  Math.max(a[3], b[3]),
];
const width = (r: Rect) => r[2] - r[0],
  height = (r: Rect) => r[3] - r[1];
const valid = (r: unknown): r is Rect =>
  Array.isArray(r) &&
  r.length === 4 &&
  r.every(Number.isFinite) &&
  width(r) > 0 &&
  height(r) > 0;
function blocks(page: TextPage) {
  const result: Block[] = [];
  let block: Block | undefined, last: Word | undefined;
  for (const [index, ch] of page.chars.entries()) {
    const r = ch.inlineRect || ch.rect,
      s = ch.c || ch.u;
    if (!valid(r) || !s || ch.ignorable) continue;
    const word = {
      s,
      r,
      index,
      endLine: !!ch.lineBreakAfter,
      endPara: !!ch.paragraphBreakAfter,
      space: !!ch.spaceAfter,
    };
    const newColumnOrGap =
      last?.endLine &&
      (r[1] > last.r[1] + height(r) * 0.6 ||
        last.r[1] - r[1] > 1.7 * Math.max(height(last.r), height(r)));
    if (!block || last?.endPara || newColumnOrGap) {
      block = { words: [], r: [...r] };
      result.push(block);
    }
    block.words.push(word);
    block.r = union(block.r, r);
    last = word;
  }
  return result;
}
function project(r: Rect, from: Rect, to: Rect) {
  return r.map((v, i) => {
    const k = i % 2;
    return (
      to[k] + ((v - from[k]) * (to[k + 2] - to[k])) / (from[k + 2] - from[k])
    );
  });
}
function matchScore(r: Rect, t: Rect, lineHeight: number) {
  const x =
    Math.max(0, Math.min(r[2], t[2]) - Math.max(r[0], t[0])) /
    Math.min(width(r), width(t));
  const y =
    Math.max(0, Math.min(r[3], t[3]) - Math.max(r[1], t[1])) /
    Math.min(height(r), height(t));
  if (x < 0.55 || y < 0.28) return 0;
  const top = Math.abs(r[3] - t[3]),
    left = Math.abs(r[0] - t[0]);
  if (
    top > Math.max(2.5 * lineHeight, 0.38 * height(r)) ||
    left > Math.max(3 * lineHeight, 0.3 * width(r))
  )
    return 0;
  return (
    x * 0.25 +
    y * 0.25 +
    0.3 / (1 + top / lineHeight) +
    0.2 / (1 + left / lineHeight)
  );
}
function lineRects(words: Word[]) {
  const rects: Rect[] = [];
  let r: Rect | undefined;
  for (const w of words) {
    r = r ? union(r, w.r) : [...w.r];
    if (w.endLine || w.endPara) {
      rects.push(r);
      r = undefined;
    }
  }
  if (r) rects.push(r);
  return rects;
}
function containsCenter(rects: Rect[], r: Rect) {
  const x = (r[0] + r[2]) / 2,
    y = (r[1] + r[3]) / 2;
  return rects.some(
    (t) =>
      x >= t[0] - 0.5 && x <= t[2] + 0.5 && y >= t[1] - 0.5 && y <= t[3] + 0.5,
  );
}
export type PhraseContext = {
  source: Word[];
  selected: Word[];
  target: Word[];
};
export function locateHighlights(
  source: TextPage,
  target: TextPage,
  selection: Rect[],
) {
  if (
    !valid(source.view) ||
    !valid(target.view) ||
    !selection?.length ||
    !selection.every(valid)
  )
    return null;
  const candidates = blocks(target),
    contexts: PhraseContext[] = [],
    used = new Set<Block>();
  for (const s of blocks(source)) {
    const selected = s.words.filter((w) => containsCenter(selection, w.r));
    if (!selected.length) continue;
    const r = project(s.r, source.view, target.view);
    const h = height(project(s.words[0].r, source.view, target.view));
    const ranked = candidates
      .map((b) => ({ b, score: matchScore(r, b.r, h) }))
      .filter((q) => q.score >= 0.64)
      .sort((a, b) => b.score - a.score);
    if (
      !ranked.length ||
      (ranked[1] && ranked[0].score - ranked[1].score < 0.1) ||
      used.has(ranked[0].b)
    )
      return null;
    used.add(ranked[0].b);
    contexts.push({ source: s.words, selected, target: ranked[0].b.words });
  }
  return contexts.length ? contexts : null;
}
export function drawHighlight(ranges: Word[][], selectedLineCount: number) {
  const rects: Rect[] = [],
    texts: string[] = [];
  for (const words of ranges) {
    if (!words.length) return null;
    const lines = lineRects(words);
    if (lines.length > Math.max(8, selectedLineCount * 4)) return null;
    rects.push(...lines);
    texts.push(
      words
        .map((w) => w.s + (w.space || w.endLine ? " " : ""))
        .join("")
        .trim(),
    );
  }
  return rects.length
    ? { rects, text: texts.join(" … "), firstIndex: ranges[0][0].index }
    : null;
}
export function mapHighlight(
  source: TextPage,
  target: TextPage,
  selection: Rect[],
  glossary: Glossary = new Map(),
) {
  const parts = locateHighlights(source, target, selection);
  if (!parts) return null;
  const ranges = parts.map((p) =>
    matchSelection(p.source, p.selected, p.target, glossary),
  );
  return ranges.every((r) => r.length)
    ? drawHighlight(ranges.flat(), selection.length)
    : null;
}
