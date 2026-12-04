export type BatchEntry = {
  source?: Zotero.Item;
  label: string;
  reason?: string;
};

function isOriginal(item: Zotero.Item) {
  if (!item.isPDFAttachment() || item.deleted || !item.parentID) return false;
  const title = String(item.getField("title") || "");
  let filename: string;
  try {
    filename = item.attachmentFilename || "";
  } catch {
    return false;
  }
  return (
    !/^(?:ch|zh(?:-cn)?)[ _-]|^(?:中文(?:版|译文)|译文)/i.test(title) &&
    !/^(?:ch|zh(?:-cn)?)[ _-]|(?:^|[._-])(?:mono|dual|compare|mono-cut|dual-cut|crop-compare)\.pdf$/i.test(
      filename,
    ) &&
    !String(item.getField("url")).startsWith("urn:zotero-pdf-pair:")
  );
}

// Explicitly selected child PDFs take precedence over their selected parent.
export async function batchSources(
  items: Zotero.Item[],
): Promise<BatchEntry[]> {
  const candidates = new Set(items.filter(isOriginal).map((i) => i.parentID));
  const seen = new Set<number>();
  const result: BatchEntry[] = [];
  for (const selected of items) {
    const label = String(selected.getField("title") || selected.key);
    let file = selected;
    if (selected.isRegularItem() && !selected.deleted) {
      if (candidates.has(selected.id)) continue;
      try {
        const children = Zotero.Items.get(
          selected.getAttachments(),
        ) as Zotero.Item[];
        const pdfs = children.filter(isOriginal);
        const best =
          pdfs.length > 1 ? await selected.getBestAttachment() : pdfs[0];
        if (!best || !pdfs.some((p) => p.id === best.id)) {
          result.push({
            label,
            reason: pdfs.length
              ? "请直接选中要翻译的原文 PDF"
              : "没有可翻译的原文 PDF",
          });
          continue;
        }
        file = best;
      } catch {
        result.push({ label, reason: "读取附件失败，请检查此条目。" });
        continue;
      }
    } else if (!isOriginal(file)) {
      result.push({ label, reason: "已跳过译文、非 PDF 或独立附件" });
      continue;
    }
    if (!seen.has(file.id)) {
      seen.add(file.id);
      result.push({ source: file, label: file.attachmentFilename || label });
    }
  }
  return result;
}
