import type { Word } from "./highlightMapping";

export type Glossary = ReadonlyMap<string, string>;
type Span = { start: number; end: number };
type Link = { zh: Span; en: Span };
const hasContent = (w: Word) => /[\p{L}\p{N}]/u.test(w.s);
const compact = (s: string) =>
  s.normalize("NFKC").toLowerCase().replace(/\s+/g, "");

// Track PDF glyph offsets as well as text. PDF.js can report spaces through
// spaceAfter without supplying a separate glyph for them.
function tape(words: Word[], spaces: boolean) {
  let text = "";
  const owner: number[] = [];
  for (const [i, w] of words.entries()) {
    const part = spaces ? w.s.normalize("NFKC").toLowerCase() : compact(w.s);
    text += part;
    for (let j = 0; j < part.length; j++) owner.push(i);
    if (spaces && (w.space || w.endLine)) {
      text += " ";
      owner.push(i);
    }
  }
  return { text, owner };
}
function literal(source: Word[], target: Word[]): Word[] | undefined {
  const needle = compact(source.map((w) => w.s).join(""));
  if (needle.length < 2) return;
  const { text, owner } = tape(target, false);
  const at = text.indexOf(needle);
  if (at < 0 || text.lastIndexOf(needle) !== at) return;
  const first = owner[at],
    last = owner[at + needle.length - 1];
  const joined = (w: Word | undefined) => w && !w.space && !w.endLine;
  if (
    first > 0 &&
    /[a-z0-9]$/i.test(target[first - 1].s) &&
    joined(target[first - 1]) &&
    /^[a-z0-9]/i.test(needle)
  )
    return;
  if (
    /[a-z0-9]$/i.test(needle) &&
    joined(target[last]) &&
    /^[a-z0-9]/i.test(target[last + 1]?.s || "")
  )
    return;
  return target.slice(first, last + 1);
}
function split(words: Word[], clauses = false) {
  const out: Word[][] = [];
  let part: Word[] = [];
  for (const [i, w] of words.entries()) {
    part.push(w);
    if (
      /[。！？!?]$/.test(w.s) ||
      (w.s.endsWith(".") &&
        (w.space ||
          w.endLine ||
          !words[i + 1] ||
          /^\s/.test(words[i + 1].s))) ||
      (clauses && /[，、,；;：:]$/.test(w.s))
    ) {
      if (part.some(hasContent)) out.push(part);
      part = [];
    }
  }
  if (part.some(hasContent)) out.push(part);
  return out;
}
const stem = (s: string) =>
  s
    .replace(/([^aeiou])ies$/, "$1y")
    .replace(/(sh|ch|ss|x|z)es$/, "$1")
    .replace(/([^suia])s$/, "$1");
function englishPhrases(words: Word[]) {
  const { text, owner } = tape(words, true);
  const tokens = Array.from(text.matchAll(/[a-z]+/g));
  const out = new Map<string, Span | null>();
  for (let i = 0; i < tokens.length; i++) {
    let prefixes = [""];
    const first = tokens[i].index!;
    for (let j = i; j < Math.min(i + 4, tokens.length); j++) {
      const t = tokens[j],
        at = t.index!;
      if (
        j > i &&
        !/^\s+$/.test(
          text.slice(tokens[j - 1].index! + tokens[j - 1][0].length, at),
        )
      )
        break;
      // -zes/-ches can be -es or a silent-e noun plus -s (sizes, caches).
      // Keep both analyses; the actual dictionary gloss decides the match.
      const forms = new Set([stem(t[0])]);
      if (/(?:z|ch)es$/.test(t[0])) forms.add(t[0].slice(0, -1));
      prefixes = prefixes.flatMap((prefix) =>
        [...forms].map((form) => (prefix ? prefix + " " + form : form)),
      );
      for (const phrase of prefixes) {
        out.set(
          phrase,
          out.has(phrase)
            ? null
            : { start: owner[first], end: owner[at + t[0].length - 1] + 1 },
        );
      }
    }
  }
  return out;
}
const covers = (scope: Word[], chosen: Set<number>) =>
  scope.every((w) => !hasContent(w) || chosen.has(w.index));
const intersects = (a: Span, b: Span) => a.start < b.end && b.start < a.end;

// Compare coordinated noun phrases independently. A translated compound can
// have an implicit modifier (one English word for two Chinese terms). Infer
// such a link only at a shared list boundary, with a unique lexical anchor.
function listParts(words: Word[], chinese: boolean) {
  const { text, owner } = tape(words, !chinese);
  const separators = chinese ? /以及|或者|和|与|及|或/g : /\b(?:and|or)\b/g;
  const kinds: string[] = [],
    parts: Span[] = [];
  let start = 0;
  const append = (end: number) => {
    let first = start;
    while (first < end && !hasContent(words[first])) first++;
    while (first < end && !hasContent(words[end - 1])) end--;
    parts.push({ start: first, end });
  };
  for (const hit of text.matchAll(separators)) {
    append(owner[hit.index!]);
    kinds.push(/^(?:or|或|或者)$/.test(hit[0]) ? "or" : "and");
    start = owner[hit.index! + hit[0].length - 1] + 1;
  }
  append(words.length);
  return { kinds, parts };
}
function compoundLinks(
  links: Link[],
  zh: Word[],
  en: Word[],
  glossary: Glossary,
): Link[] {
  const a = listParts(zh, true),
    b = listParts(en, false);
  if (!a.kinds.length || a.kinds.join() !== b.kinds.join()) return [];
  const within = (inner: Span, outer: Span) =>
    inner.start >= outer.start && inner.end <= outer.end;
  const groups = a.parts.map((part, i) =>
    links.filter(
      (l) =>
        within(l.zh, part) &&
        within(l.en, b.parts[i]) &&
        l.zh.end - l.zh.start >= 2,
    ),
  );
  if (groups.some((group) => !group.length)) return [];
  const added: Link[] = [];
  for (const [i, group] of groups.entries()) {
    const z = a.parts[i],
      e = b.parts[i];
    for (const l of group) {
      const extend = (gap: Span) => {
        const term = compact(
          zh
            .slice(gap.start, gap.end)
            .map((w) => w.s)
            .join(""),
        );
        if (
          !/^[\u3400-\u9fff]{2}$/.test(term) ||
          /[不非无無未否]/.test(term) ||
          !glossary.has(term)
        )
          return;
        if (
          links.some(
            (other) => intersects(other.zh, gap) && within(other.en, e),
          )
        )
          return;
        added.push({
          zh: {
            start: Math.min(l.zh.start, gap.start),
            end: Math.max(l.zh.end, gap.end),
          },
          en: l.en,
        });
      };
      if (l.en.start === e.start && l.zh.start > z.start)
        extend({ start: z.start, end: l.zh.start });
      if (l.en.end === e.end && l.zh.end < z.end)
        extend({ start: l.zh.end, end: z.end });
    }
  }
  return added;
}
function phraseLinks(zh: Word[], en: Word[], glossary: Glossary) {
  const english = englishPhrases(en),
    { text, owner } = tape(zh, false),
    links: Link[] = [];
  for (let i = 0; i < text.length; i++) {
    for (let n = 1; n <= 8 && i + n <= text.length; n++) {
      if (!/[\u3400-\u9fff]/.test(text[i + n - 1])) break;
      const meanings = glossary.get(text.slice(i, i + n));
      if (!meanings) continue;
      const found = new Map<string, Span>();
      for (const gloss of meanings.split("|")) {
        const hit = english.get(gloss.split(" ").map(stem).join(" "));
        if (hit) found.set(hit.start + "-" + hit.end, hit);
      }
      // Discard alternative, disjoint senses; a longer gloss can subsume its synonym.
      const spans = [...found.values()].sort(
        (a, b) => b.end - b.start - (a.end - a.start),
      );
      if (
        !spans.length ||
        spans.some((x) => x.start < spans[0].start || x.end > spans[0].end)
      )
        continue;
      links.push({
        zh: { start: owner[i], end: owner[i + n - 1] + 1 },
        en: spans[0],
      });
    }
  }
  return links.concat(compoundLinks(links, zh, en, glossary));
}
function lexical(
  source: Word[],
  target: Word[],
  selected: Word[],
  glossary: Glossary,
) {
  const hanCount = (ws: Word[]) =>
    ws.filter((w) => /[\u3400-\u9fff]/.test(w.s)).length;
  const a = hanCount(source),
    b = hanCount(target);
  if (a === b || Math.max(a, b) === 0) return [];
  const chineseSource = a > b;
  const links = phraseLinks(
    chineseSource ? source : target,
    chineseSource ? target : source,
    glossary,
  );
  const spans = links.map((l) => ({
    from: chineseSource ? l.zh : l.en,
    to: chineseSource ? l.en : l.zh,
  }));
  const chosen = new Set(selected.map((w) => w.index)),
    matched = new Set<number>(),
    hits: Span[] = [];
  for (const link of spans) {
    const from = source.slice(link.from.start, link.from.end);
    if (!covers(from, chosen)) continue;
    // A term appearing in two distinct places does not establish which occurrence to mark.
    if (
      spans.some(
        (other) =>
          intersects(other.to, link.to) &&
          !intersects(other.from, link.from) &&
          !covers(source.slice(other.from.start, other.from.end), chosen),
      )
    )
      continue;
    if (
      spans.some(
        (other) =>
          intersects(other.from, link.from) && !intersects(other.to, link.to),
      )
    )
      continue;
    for (const w of from) matched.add(w.index);
    hits.push(link.to);
  }
  const content = selected.filter(hasContent);
  if (
    !content.length ||
    content.filter((w) => matched.has(w.index)).length / content.length < 0.55
  )
    return [];
  const runs: Span[] = [];
  for (const hit of hits.sort((x, y) => x.start - y.start)) {
    const last = runs[runs.length - 1];
    if (
      last &&
      (hit.start <= last.end ||
        target.slice(last.end, hit.start).every((w) => /^\s*$/.test(w.s)))
    )
      last.end = Math.max(last.end, hit.end);
    else runs.push({ ...hit });
  }
  return runs.map((r) => target.slice(r.start, r.end));
}
// Some PDFs expose a short translated line as a complete paragraph while the
// opposite reader groups the entire passage. Never promote that line to a
// much larger structural unit just because it covered the smaller block.
function comparableScope(from: Word[], to: Word[]) {
  const units = (words: Word[]) => {
    const text = tape(words, true).text;
    return (
      (text.match(/[\u3400-\u9fff]/g)?.length || 0) +
      1.5 * (text.match(/[a-z0-9]+/g)?.length || 0)
    );
  };
  return units(to) <= Math.max(6, units(from) * 2);
}
export function matchSelection(
  source: Word[],
  selected: Word[],
  target: Word[],
  glossary: Glossary,
): Word[][] {
  const exact = literal(selected, target);
  if (exact) return [exact];
  const chosen = new Set(selected.map((w) => w.index));
  if (covers(source, chosen) && comparableScope(source, target))
    return [target];
  const src = split(source),
    dst = split(target);
  if (src.length !== dst.length)
    return lexical(source, target, selected, glossary);
  const result: Word[][] = [];
  for (const [i, sentence] of src.entries()) {
    const part = sentence.filter((w) => chosen.has(w.index));
    if (!part.some(hasContent)) continue;
    const other = dst[i];
    if (covers(sentence, chosen) && comparableScope(sentence, other)) {
      result.push(other);
      continue;
    }
    const hit = literal(part, other);
    if (hit) {
      result.push(hit);
      continue;
    }
    // Aligned comma/list boundaries disambiguate e.g. the first of two
    // occurrences of 问题 in different clauses of the same sentence.
    const a = split(sentence, true),
      b = split(other, true);
    if (a.length < 2 || a.length !== b.length) {
      const runs = lexical(sentence, other, part, glossary);
      if (!runs.length) return [];
      result.push(...runs);
      continue;
    }
    for (const [j, clause] of a.entries()) {
      const piece = clause.filter((w) => chosen.has(w.index));
      if (!piece.some(hasContent)) continue;
      const runs = lexical(clause, b[j], piece, glossary);
      if (runs.length) {
        result.push(...runs);
        continue;
      }
      // Structural fallback needs the full clause, never only part of one.
      if (!covers(clause, chosen) || !comparableScope(clause, b[j])) return [];
      const words = b[j].slice();
      while (words.length && !hasContent(words[words.length - 1])) words.pop();
      if (!words.length) return [];
      result.push(words);
    }
  }
  return result;
}
