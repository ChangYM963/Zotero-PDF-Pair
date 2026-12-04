/** Build physical lines before masking or fitting translated prose. A PDF
 * "run" may be a single subscript or just the part preceding a citation. */
import type { Box } from "./pageLayout";
export const geometryVersion = 2;
export const horizontalRun = (flags: number) =>
  Number.isInteger(flags) && ((flags >> 1) & 1) === 0;
const span = (rs: Box[]): Box => [
  Math.min(...rs.map((r) => r[0])),
  Math.min(...rs.map((r) => r[1])),
  Math.max(...rs.map((r) => r[2])),
  Math.max(...rs.map((r) => r[3])),
];
export function typicalHeight(rs: Box[]): number {
  const sorted = rs
    .map((r) => ({ h: r[3] - r[1], w: Math.min(200, r[2] - r[0]) }))
    .filter((r) => r.h > 0 && r.w > 0)
    .sort((a, b) => a.h - b.h);
  const half = sorted.reduce((a, r) => a + r.w, 0) * 0.5;
  let n = 0;
  for (const r of sorted) {
    n += r.w;
    if (n >= half) return r.h;
  }
  return 0;
}
export function physicalRows(rs: Box[], w: number, h: number): Box[] {
  const runs = rs.map((r): Box => [r[0] * w, r[1] * h, r[2] * w, r[3] * h]);
  const height = typicalHeight(runs);
  if (!height) return [];
  const cy = (r: Box) => (r[1] + r[3]) / 2;
  const groups: { y: number; weight: number; runs: Box[] }[] = [];
  const large = runs.filter((r) => r[3] - r[1] >= height * 0.79);
  for (const r of [
    ...large.sort((a, b) => cy(a) - cy(b)),
    ...runs.filter((r) => r[3] - r[1] < height * 0.79),
  ]) {
    const small = r[3] - r[1] < height * 0.79,
      weight = Math.max(1, Math.min(220, r[2] - r[0]));
    let best: (typeof groups)[number] | undefined,
      dist = height * (small ? 0.77 : 0.41);
    for (const g of groups) {
      const d = Math.abs(cy(r) - g.y);
      if (d < dist) {
        best = g;
        dist = d;
      }
    }
    if (!best) {
      groups.push({ y: cy(r), weight, runs: [r] });
      continue;
    }
    best.runs.push(r);
    if (!small) {
      best.y = (best.y * best.weight + cy(r) * weight) / (best.weight + weight);
      best.weight += weight;
    }
  }
  return groups
    .sort((a, b) => a.y - b.y)
    .flatMap((g) => {
      const segments: Box[] = [];
      for (const r of g.runs.sort((a, b) => a[0] - b[0])) {
        const prev = segments.at(-1);
        if (prev && r[0] - prev[2] < height * 2)
          segments[segments.length - 1] = span([prev, r]);
        else segments.push(r);
      }
      return segments.map((r): Box => [r[0] / w, r[1] / h, r[2] / w, r[3] / h]);
    });
}
export type Face = "body" | "heading" | "label";
export function fontCSS(size: number, face: Face = "label") {
  return (
    (face === "heading" ? "bold " : "") +
    size +
    "px " +
    (face === "label"
      ? "'Microsoft YaHei', sans-serif"
      : "'Times New Roman', 'SimSun', 'Songti SC', serif")
  );
}
/** Prefer breaks between words and keep closing punctuation on its line.
 * Long identifiers may be split only if the slot cannot hold a complete token. */
export function wrapEnd(cs: string[], at: number, end: number) {
  if (end >= cs.length || end <= at + 1) return end;
  if (/[A-Za-z0-9_]/.test(cs[end - 1]) && /[A-Za-z0-9_]/.test(cs[end])) {
    let i = end;
    while (i > at && /[A-Za-z0-9_]/.test(cs[i - 1])) i--;
    if (i > at) end = i;
  }
  while (end > at + 1 && /^[，。；：、！？）】》,.!?;:%]$/.test(cs[end])) end--;
  while (end > at + 1 && /^[（【《(]$/.test(cs[end - 1])) end--;
  return end;
}

/** Interpret only explicit mathematical scripts after a single symbol. Keep
 * identifiers (e.g. model_name) and unmarked expressions unchanged. */
export function inlineAtoms(text: string): { s: string; level: number }[] {
  const out: { s: string; level: number }[] = [];
  const add = (s: string, level = 0) => {
    for (const ch of s) {
      if (
        /\p{M}/u.test(ch) &&
        out.length &&
        out[out.length - 1].level === level
      )
        out[out.length - 1].s += ch;
      else out.push({ s: ch, level });
    }
  };
  const norm = text.replace(/([\u0300-\u036f])([α-ωΑ-Ω])/g, "$2$1");
  let at = 0;
  for (const m of norm.matchAll(
    /(?<![a-zA-Z0-9_])([A-Za-zΑ-Ωα-ω])([_^])(?:\{([A-Za-z0-9α-ω+−-]{1,12})\}|([0-9]+|[a-z]{1,3}(?![A-Za-z])|[α-ω]))/gu,
  )) {
    add(norm.slice(at, m.index));
    add(m[1]);
    add(m[3] || m[4], m[2] === "_" ? -1 : 1);
    at = m.index! + m[0].length;
  }
  add(norm.slice(at));
  return out;
}
