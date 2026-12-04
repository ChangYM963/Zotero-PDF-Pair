import {
  locateHighlights,
  drawHighlight,
  type PhraseContext,
  type TextPage,
  type Word,
} from "../utils/highlightMapping";
import { matchSelection } from "../utils/highlightPhrase";
import { apiRanges, highlightAutoPref } from "./highlightAPI";

export interface HighlightPair {
  source: Zotero.Item;
  target: Zotero.Item;
  sourceDoc: any;
  targetDoc: any;
  pageOffset: number;
  current: () => boolean;
  render: (annotation: Zotero.Item | string) => Promise<void>;
  status: (message: string) => void;
}
const tails = new Map<string, Promise<void>>();
const pairKey = (p: HighlightPair) =>
  "zotero-pdf-pair.highlights." +
  p.source.libraryID +
  "." +
  [p.source.key, p.target.key].sort().join(".");
function serialized(
  p: HighlightPair,
  fn: (links: Record<string, string>, key: string) => Promise<void>,
) {
  const key = pairKey(p);
  const next = (tails.get(key) || Promise.resolve())
    .then(async () => {
      if (!p.current()) return;
      const links = JSON.parse(String(Zotero.Prefs.get(key) || "{}"));
      await fn(links, key);
    })
    .catch((e) => {
      Zotero.logError(e as Error);
      if (p.current())
        p.status("对侧高亮未同步：" + String((e as Error).message || e));
    });
  tails.set(key, next);
  return next.finally(() => {
    if (tails.get(key) === next) tails.delete(key);
  });
}
async function pageData(doc: any, index: number): Promise<TextPage> {
  const [data, page] = await Promise.all([
    doc.getPageData(Components.utils.cloneInto({ pageIndex: index }, doc)),
    doc.getPage(index + 1),
  ]);
  // Promises from PDF.js resolve across a Gecko compartment. PDFPageProxy.view
  // is a JavaScript getter and is hidden by the resolved object's Xray wrapper.
  const view = Components.utils.waiveXrays(page).view;
  return { chars: data.chars, view: Array.from(view) };
}
let lexicon: Promise<Map<string, string>> | undefined;
function loadLexicon() {
  if (!lexicon)
    lexicon = Zotero.File.getResourceAsync(
      rootURI + "content/highlight-lexicon.tsv",
    )
      .then((text) => {
        const entries = new Map<string, string>();
        for (const line of text.split("\n")) {
          const tab = line.indexOf("\t");
          if (tab > 0) entries.set(line.slice(0, tab), line.slice(tab + 1));
        }
        return entries;
      })
      .catch((e) => {
        lexicon = undefined;
        throw e;
      });
  return lexicon;
}
async function findPosition(
  p: HighlightPair,
  position: any,
  mode: "local" | "fallback" | "api",
  current: () => boolean,
) {
  const from = position.pageIndex,
    to = from + p.pageOffset;
  if (
    !p.sourceDoc ||
    !p.targetDoc ||
    !Number.isInteger(from) ||
    to < 0 ||
    to >= p.targetDoc.numPages
  )
    return null;
  const segments = [position.rects];
  if (position.nextPageRects?.length) segments.push(position.nextPageRects);
  type Part = { context: PhraseContext; ranges: Word[][] };
  const pages: { parts: Part[]; view: number[]; lines: number }[] = [];
  const missing: Part[] = [];
  for (const [n, rects] of segments.entries()) {
    if (from + n >= p.sourceDoc.numPages || to + n >= p.targetDoc.numPages)
      return null;
    const [s, t] = await Promise.all([
      pageData(p.sourceDoc, from + n),
      pageData(p.targetDoc, to + n),
    ]);
    const contexts = locateHighlights(s, t, rects);
    if (!contexts) return null;
    const glossary = mode === "api" ? null : await loadLexicon();
    const parts = contexts.map((context) => ({
      context,
      ranges: glossary
        ? matchSelection(
            context.source,
            context.selected,
            context.target,
            glossary,
          )
        : [],
    }));
    missing.push(...parts.filter((part) => !part.ranges.length));
    pages.push({ parts, view: t.view, lines: rects.length });
  }
  if (missing.length) {
    if (mode === "local" || !current()) return null;
    const matches = await apiRanges(
      missing.map((part) => part.context),
      current,
      p.status,
    );
    if (!matches || !current()) return null;
    missing.forEach((part, i) => {
      part.ranges = matches[i];
    });
  }
  const mapped = [];
  for (const page of pages) {
    const hit = drawHighlight(
      page.parts.flatMap((part) => part.ranges),
      page.lines,
    );
    if (!hit) return null;
    mapped.push({
      ...hit,
      top: Math.max(0, Math.floor(page.view[3] - hit.rects[0][3])),
    });
  }
  const first = mapped[0],
    pad = (v: number) => String(Math.min(v, 99999)).padStart(5, "0");
  const labels = await p.targetDoc.getPageLabels();
  return {
    position: {
      pageIndex: to,
      rects: first.rects,
      ...(mapped[1] ? { nextPageRects: mapped[1].rects } : {}),
    },
    pageLabel: labels?.[to] || String(to + 1),
    sortIndex: [
      pad(to),
      String(first.firstIndex).padStart(6, "0"),
      pad(first.top),
    ].join("|"),
    text: mapped.map((m) => m.text).join(" "),
  };
}
export async function mirrorHighlight(
  p: HighlightPair,
  note: Zotero.Item,
  isNew: boolean,
  positionChanged: boolean,
  repairOnly = false,
  useAPI = false,
) {
  if (note.annotationType !== "highlight" || note.annotationIsExternal) return;
  await serialized(p, async (links, key) => {
    const slot = p.source.key + "." + note.key;
    let existingKey: string | undefined = links[slot];
    if (!isNew && !existingKey && !repairOnly) return;
    const peer =
      existingKey &&
      Zotero.Items.getByLibraryAndKey(p.target.libraryID, existingKey);
    if (existingKey && !peer && !isNew) {
      // If the user deleted one end with linking paused, do not resurrect it.
      delete links[slot];
      delete links[p.target.key + "." + existingKey];
      Zotero.Prefs.set(key, JSON.stringify(links));
      if (!repairOnly) return;
      existingKey = undefined;
    }
    if (
      peer &&
      (peer.parentID !== p.target.id ||
        !peer.isAnnotation() ||
        peer.annotationType !== "highlight" ||
        peer.annotationIsExternal ||
        !(peer as any).isEditable())
    )
      throw Error("对侧标注不可编辑。");
    const snapshot = note.annotationPosition;
    const original = (await Zotero.Annotations.toJSON(note)) as any;
    const current = () =>
      p.current() &&
      !!Zotero.Items.getByLibraryAndKey(note.libraryID, note.key) &&
      !note.deleted &&
      snapshot === note.annotationPosition;
    let json: any;
    if (!peer || positionChanged) {
      const mode = useAPI
        ? "api"
        : Zotero.Prefs.get(highlightAutoPref) === true
          ? "fallback"
          : "local";
      const mapped = await findPosition(
        p,
        original.position,
        mode,
        () =>
          current() &&
          (mode !== "fallback" || Zotero.Prefs.get(highlightAutoPref) === true),
      );
      if (!current()) return;
      if (!mapped) {
        p.status(
          repairOnly || mode !== "local"
            ? "没有找到足够明确的对应短语，现有标注已保留。"
            : "未找到可靠对应文字。可选中本侧高亮，点击“API 补配”。",
        );
        return;
      }
      json = { type: "highlight", ...mapped };
    } else {
      json = await Zotero.Annotations.toJSON(peer);
    }
    if (!current() || p.source.deleted || p.target.deleted) return;
    const peerKey = existingKey || Zotero.Utilities.generateObjectKey();
    if (!existingKey) {
      if (Zotero.Items.getByLibraryAndKey(p.target.libraryID, peerKey))
        throw Error("标注键冲突，请重试。");
      links[slot] = peerKey;
      links[p.target.key + "." + peerKey] = note.key;
      Zotero.Prefs.set(key, JSON.stringify(links));
    }
    const style =
      repairOnly && peer
        ? ((await Zotero.Annotations.toJSON(peer)) as any)
        : original;
    if (!current()) return;
    const saved = await Zotero.Annotations.saveFromJSON(p.target, {
      ...(repairOnly ? style : {}),
      ...json,
      key: peerKey,
      color: style.color,
      comment: style.comment || "",
      tags: style.tags || [],
    });
    if (p.current()) await p.render(saved);
    p.status(
      repairOnly
        ? peer
          ? "已按选中范围修正对侧高亮。"
          : "已补上并关联对侧高亮。"
        : "",
    );
  });
}
export async function removeMirror(p: HighlightPair, sourceKey: string) {
  await serialized(p, async (links, key) => {
    const slot = p.source.key + "." + sourceKey,
      peerKey = links[slot];
    if (!peerKey) return;
    const reverse = p.target.key + "." + peerKey;
    if (links[reverse] !== sourceKey) return;
    const peer = Zotero.Items.getByLibraryAndKey(p.target.libraryID, peerKey);
    if (peer) {
      if (
        peer.parentID !== p.target.id ||
        !peer.isAnnotation() ||
        peer.annotationType !== "highlight" ||
        peer.annotationIsExternal ||
        !(peer as any).isEditable()
      )
        throw Error("对侧标注不可编辑。");
      await peer.eraseTx();
    }
    delete links[slot];
    delete links[reverse];
    if (Object.keys(links).length) Zotero.Prefs.set(key, JSON.stringify(links));
    else Zotero.Prefs.clear(key);
    if (p.current()) await p.render(peerKey);
  });
}
