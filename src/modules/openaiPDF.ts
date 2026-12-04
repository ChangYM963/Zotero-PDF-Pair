/** Extract page text without sending the source file or images to the provider. */
export async function extractPages(
  source: Zotero.Item,
  allowScans = false,
): Promise<string[]> {
  const worker = (Zotero as any).PDFWorker;
  const full = await worker.getFullText(source.id, null, true);
  const count = full.totalPages;
  if (!Number.isInteger(count) || count < 1)
    throw new Error("无法读取 PDF 页数。");
  let pages = String(full.text || "").split("\f");
  // getFullText trims outer form feeds, so blank covers/end pages need special handling.
  if (pages.length !== count && full.text.trim()) {
    const indices = Array.from({ length: count }, (_, i) => i);
    const path = await source.getFilePathAsync();
    if (!path) throw new Error("原文 PDF 不在本机。");
    const bytes = await IOUtils.read(path);
    pages = [];
    for (const i of indices) {
      const buf = new Uint8Array(bytes).buffer;
      const p = await worker._enqueue(
        () =>
          worker._query("pdf.getFulltext", { buf, pageIndexes: [i] }, [buf]),
        true,
      );
      pages.push(String(p.text || ""));
    }
  }
  if (allowScans && !full.text.trim()) return Array(count).fill("");
  if (!pages.some((p) => p.trim()))
    throw new Error(
      "此 PDF 没有可提取的文字（可能是扫描件）。请先做 OCR，未调用 API。",
    );
  return pages.map((p) => p.trim());
}

/** Rasterize only the requested page, after the user chooses to send an image. */
export async function pageImage(
  source: Zotero.Item,
  index: number,
): Promise<string> {
  const file = await source.getFilePathAsync();
  if (!file) throw new Error("找不到原文 PDF。");
  const w = Zotero.getMainWindow() as any,
    worker = (Zotero as any).PDFWorker;
  const buf = new Uint8Array(await IOUtils.read(file)).buffer;
  // renderArea intersects this rectangle with the actual page crop box.
  const rendered = await worker._enqueue(
    () =>
      worker._query(
        "pdf.renderArea",
        { buf, pageIndex: index, rect: [-1e7, -1e7, 1e7, 1e7], scale: 2.5 },
        [buf],
      ),
    true,
  );
  if (!rendered?.buf)
    throw new Error("无法读取原文第 " + (index + 1) + " 页图像，未发送本页。");
  const bitmap = await w.createImageBitmap(
    new w.Blob([rendered.buf], { type: "image/png" }),
  );
  const canvas = w.document.createElementNS(
    "http://www.w3.org/1999/xhtml",
    "canvas",
  );
  try {
    const scale = Math.min(1, 2200 / Math.max(bitmap.width, bitmap.height));
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", 0.94);
  } finally {
    bitmap.close();
    canvas.width = canvas.height = 1;
  }
}
