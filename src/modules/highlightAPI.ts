import type { PhraseContext, Word } from "../utils/highlightMapping";
import { digest } from "./openaiCache";
import {
  account,
  defaults,
  highlightSettings,
  defaultHighlightEffort,
  validateChoice,
} from "./llmSettings";
export {
  highlightModelPref,
  highlightAutoPref,
  highlightEffortPref,
  defaultHighlightEffort,
} from "./llmSettings";
export const defaultHighlightModel = "gpt-5.6-luna";

type Excerpt = {
  id: number;
  source: string;
  selection: { start: number; quote: string }[];
  target: string;
};
declare const PDF2zhOfficial: {
  alignHighlights(
    model: string,
    excerpts: Excerpt[],
    effort: string,
    provider: string,
  ): Promise<unknown>;
};
function surface(words: Word[]) {
  let text = "";
  const owners: number[] = [];
  for (const [i, w] of words.entries()) {
    const chars = w.s.normalize("NFKC") + (w.space || w.endLine ? " " : "");
    for (const ch of chars) {
      if (/\s/u.test(ch)) {
        if (text.length && !text.endsWith(" ")) {
          text += " ";
          owners.push(i);
        }
      } else {
        text += ch;
        for (let n = 0; n < ch.length; n++) owners.push(i);
      }
    }
  }
  if (text.endsWith(" ")) {
    text = text.slice(0, -1);
    owners.pop();
  }
  return { text, owners };
}
function prepare(p: PhraseContext, id: number): Excerpt {
  const source = surface(p.source),
    selected = new Set(p.selected.map((w) => w.index));
  const selection: Excerpt["selection"] = [];
  let start = -1;
  for (let i = 0; i <= source.text.length; i++) {
    const inSelection =
      i < source.text.length && selected.has(p.source[source.owners[i]].index);
    if (inSelection && start < 0) start = i;
    if (!inSelection && start >= 0) {
      const raw = source.text.slice(start, i),
        quote = raw.trim();
      if (quote) selection.push({ quote, start: start + raw.indexOf(quote) });
      start = -1;
    }
  }
  return { id, source: source.text, selection, target: surface(p.target).text };
}
function units(text: string) {
  return (
    (text.match(/[\p{Script=Han}]/gu)?.length || 0) +
    1.5 * (text.match(/[\p{Script=Latin}\p{N}]+/gu)?.length || 0)
  );
}
// The model selects literal quotes. Only Zotero's own glyphs may supply rectangles.
export function verifyQuotes(
  context: PhraseContext,
  excerpt: Excerpt,
  quotes: unknown,
): Word[][] | null {
  if (!Array.isArray(quotes) || !quotes.length || quotes.length > 6)
    return null;
  const { text, owners } = surface(context.target),
    pieces: { a: number; b: number }[] = [];
  for (const quote of quotes) {
    if (typeof quote !== "string" || !quote.trim() || quote !== quote.trim())
      return null;
    const at = text.indexOf(quote),
      end = at + quote.length;
    if (at < 0 || at !== text.lastIndexOf(quote)) return null;
    if (
      /[\p{Script=Latin}\p{N}]/u.test(text[at - 1] || "") &&
      /^[\p{Script=Latin}\p{N}]/u.test(quote)
    )
      return null;
    if (
      /[\p{Script=Latin}\p{N}]/u.test(text[end] || "") &&
      /[\p{Script=Latin}\p{N}]$/u.test(quote)
    )
      return null;
    const a = owners[at],
      b = owners[end - 1] + 1;
    if (
      (a === owners[at - 1] && text[at - 1] !== " ") ||
      (owners[end] === b - 1 && text[end] !== " ")
    )
      return null;
    pieces.push({ a, b });
  }
  pieces.sort((x, y) => x.a - y.a);
  if (pieces.some((p, i) => i > 0 && p.a < pieces[i - 1].b)) return null;
  const selected = units(excerpt.selection.map((s) => s.quote).join(" ")),
    matched = units(quotes.join(" "));
  if (
    !matched ||
    matched > Math.max(4, selected * 2.2) ||
    (selected < units(excerpt.source) * 0.6 &&
      matched >= units(text) * 0.9 &&
      units(text) > 4)
  )
    return null;
  return pieces.map((p) => context.target.slice(p.a, p.b));
}
function resolveResult(parts: PhraseContext[], excerpts: Excerpt[], body: any) {
  if (!Array.isArray(body?.matches) || body.matches.length !== parts.length)
    return null;
  const resolved: Word[][][] = [];
  for (const [id, p] of parts.entries()) {
    const row = body.matches.find((m: any) => m?.id === id);
    const ranges = row && verifyQuotes(p, excerpts[id], row.quotes);
    if (!ranges) return null;
    resolved.push(ranges);
  }
  return resolved;
}
export async function apiRanges(
  parts: PhraseContext[],
  current: () => boolean,
  status: (msg: string) => void,
) {
  const excerpts = parts.map(prepare);
  if (
    parts.length > 6 ||
    excerpts.some((e) => !e.selection.length) ||
    excerpts.reduce((n, e) => n + e.source.length + e.target.length, 0) > 6000
  )
    throw Error("上下文过长或没有可选文字，请缩小选区。");
  const { provider, model, effort } = highlightSettings();
  validateChoice(provider, model, effort);
  // Reuse 0.4.0 results at their original effort. Other efforts have separate caches.
  const hash = await digest(
    JSON.stringify(
      provider !== "openai"
        ? [
            3,
            provider,
            account(provider)?.apiUrl || defaults[provider].base,
            model,
            effort,
            excerpts,
          ]
        : effort === defaultHighlightEffort(model)
          ? [1, model, excerpts]
          : [2, model, effort, excerpts],
    ),
  );
  const key = "zotero-pdf-pair.highlightAPIHits." + hash;
  const cached = Zotero.Prefs.get(key);
  if (typeof cached === "string") {
    try {
      const hits = resolveResult(parts, excerpts, JSON.parse(cached));
      if (hits) return hits;
    } catch {
      /* Revalidate cached data against current glyphs. */
    }
  }
  if (!current()) return null;
  status("正在用 " + model + " 查找对应短语…");
  const answer = await PDF2zhOfficial.alignHighlights(
    model,
    excerpts,
    effort,
    provider,
  );
  if (!current()) return null;
  const hits = resolveResult(parts, excerpts, answer);
  if (hits) Zotero.Prefs.set(key, JSON.stringify(answer));
  return hits;
}
