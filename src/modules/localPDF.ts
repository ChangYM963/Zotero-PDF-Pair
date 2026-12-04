import { fontCSS, type Face } from "./paragraphFlow";
import type { Scene } from "./pageLayout";
/** Small, self-contained PDF writer: embed the Chinese glyphs actually used in
 * the document. Type 3 fonts have real Unicode mappings for search/selection.
 * No temporary HTML, external fonts, browser print service or network required. */
const hex = (n: number, d = 2) => n.toString(16).padStart(d, "0");
const f = (n: number) => Number(n.toFixed(3));
function canvas() {
  return Zotero.getMainWindow().document.createElementNS(
    "http://www.w3.org/1999/xhtml",
    "canvas",
  ) as HTMLCanvasElement;
}
type Glyph = {
  font: number;
  code: number;
  width: number;
  proc: number;
  unicode: string;
};
export async function printTranslatedPDF(
  pages: string[],
  path: string,
  layout?: (page: number) => Promise<Scene>,
) {
  const objs: string[] = ["", "", ""]; // catalog 1, pages 2
  const add = (s: string) => {
    objs.push(s);
    return objs.length - 1;
  };
  const stream = (s: string) =>
    add("<< /Length " + s.length + " >>\nstream\n" + s + "\nendstream");
  const glyphs = new Map<string, Glyph>();
  const groups: Glyph[][] = [];
  const c = canvas();
  const ctx = c.getContext("2d", {
    willReadFrequently: true,
  }) as CanvasRenderingContext2D;

  function glyph(ch: string, face: Face = "label"): Glyph {
    const key = face + "|" + ch,
      font = fontCSS(80, face);
    const got = glyphs.get(key);
    if (got) return got;
    ctx.font = font;
    const m = ctx.measureText(ch),
      unit = 12.5;
    const width = f(m.width * unit),
      left = Math.floor(-m.actualBoundingBoxLeft) - 1,
      top = Math.ceil(m.actualBoundingBoxAscent) + 1;
    const w = Math.max(1, Math.ceil(m.actualBoundingBoxRight) - left + 1),
      h = Math.max(1, top + Math.ceil(m.actualBoundingBoxDescent) + 1);
    c.width = w;
    c.height = h;
    ctx.font = font;
    ctx.fillStyle = "black";
    ctx.fillText(ch, -left, top);
    const data = ctx.getImageData(0, 0, w, h).data,
      stride = Math.ceil(w / 8);
    const packed = new Uint8Array(h * stride).fill(255);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++)
        if (data[4 * (y * w + x) + 3] >= 96)
          packed[y * stride + (x >> 3)] &= ~(128 >> (x % 8));
    const x = f(left * unit),
      y = f((top - h) * unit);
    const draw =
      width +
      " 0 " +
      x +
      " " +
      y +
      " " +
      f(x + w * unit) +
      " " +
      f(y + h * unit) +
      " d1\nq " +
      f(w * unit) +
      " 0 0 " +
      f(h * unit) +
      " " +
      x +
      " " +
      y +
      " cm\nBI /W " +
      w +
      " /H " +
      h +
      " /BPC 1 /IM true /D [0 1] /F /AHx ID\n" +
      Array.from(packed, (b) => hex(b)).join("") +
      ">\nEI\nQ";
    const group = Math.floor(glyphs.size / 240),
      code = (glyphs.size % 240) + 1;
    const g = {
      font: group,
      code,
      width,
      proc: stream(draw),
      unicode: ch
        .split("")
        .map((u) => hex(u.charCodeAt(0), 4))
        .join(""),
    };
    (groups[group] ||= []).push(g);
    glyphs.set(key, g);
    return g;
  }
  const contents: number[] = [],
    bounds: number[][] = [],
    backgrounds: number[] = [];
  const binary = new Map<number, Uint8Array>();
  for (let i = 0; i < pages.length; i++) {
    const scene = layout ? await layout(i) : undefined;
    const body = scene ? "" : pages[i] || "本页无可提取文字，请参阅左侧原文。";
    const paras = body.split(/\r?\n/);
    const wrap = (size: number) => {
      const rows: string[] = [];
      for (const p of paras) {
        let line = "",
          x = 0;
        for (const word of p.match(/[a-zA-Z0-9_.:/+-]+|./gu) || []) {
          const width = (s: string) =>
            Array.from(s, (ch) => (glyph(ch).width * size) / 1000).reduce(
              (a, b) => a + b,
              0,
            );
          const pieces = width(word) > 526 ? Array.from(word) : [word];
          for (const piece of pieces) {
            const w = width(piece);
            if (x + w > 526 && line) {
              rows.push(line.trimEnd());
              line = "";
              x = 0;
            }
            if (!line && !piece.trim()) continue;
            line += piece;
            x += w;
          }
        }
        rows.push(line.trimEnd());
      }
      return rows;
    };
    let size = 12.5,
      rows = wrap(size);
    while (rows.length * size * 1.52 > 735 && size > 6) {
      size -= 0.5;
      rows = wrap(size);
    }
    const leading = Math.min(size * 1.52, 735 / Math.max(1, rows.length));
    size = Math.min(size, leading / 1.2);
    let cmds = "0.15 g\n";
    const line = (
      s: string,
      y: number,
      fs: number,
      x = 34,
      face: Face = "label",
    ) => {
      cmds += "BT 1 0 0 1 " + f(x) + " " + f(y) + " Tm\n";
      let current = -1,
        run = "";
      for (const ch of s.match(/\P{M}\p{M}*|\p{M}/gu) || []) {
        const g = glyph(ch, face);
        if (g.font !== current) {
          if (run) cmds += "<" + run + "> Tj\n";
          run = "";
          current = g.font;
          cmds += "/F" + current + " " + f(fs) + " Tf\n";
        }
        run += hex(g.code);
      }
      if (run) cmds += "<" + run + "> Tj\n";
      cmds += "ET\n";
    };
    if (scene) {
      const raw = (Zotero.getMainWindow() as any).atob(
        scene.image.split(",")[1],
      );
      const bytes = Uint8Array.from(raw as string, (ch) => ch.charCodeAt(0));
      const id = add(
        "<< /Type /XObject /Subtype /Image /Width " +
          scene.pixelW +
          " /Height " +
          scene.pixelH +
          " /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length " +
          bytes.length +
          " >>\nstream\n",
      );
      binary.set(id, bytes);
      backgrounds.push(id);
      bounds.push([scene.w, scene.h]);
      const rgb = (c: string) =>
        [1, 3, 5]
          .map((j) => f(parseInt(c.slice(j, j + 2), 16) / 255))
          .join(" ") + " rg\n";
      cmds =
        "q " +
        f(scene.ow) +
        " 0 0 " +
        f(scene.oh) +
        " 0 " +
        f(scene.h - scene.oh) +
        " cm /Original Do Q\n";
      for (const { r, color } of scene.fills)
        cmds +=
          rgb(color) +
          [r[0], scene.h - r[3], r[2] - r[0], r[3] - r[1]].map(f).join(" ") +
          " re f\n";
      for (const t of scene.runs) {
        cmds += rgb(t.color);
        line(t.s, scene.h - t.y, t.size, t.x, t.face);
      }
    } else {
      bounds.push([595, 842]);
      backgrounds.push(0);
      line("原文第 " + (i + 1) + " 页 · 简体中文", 808, 9);
      cmds += "0.78 G 0.5 w 34 797 m 561 797 l S\n0 g\n";
      rows.forEach((s, n) => line(s, 772 - n * leading, size));
    }
    contents.push(stream(cmds));
    await Zotero.Promise.delay(0);
  }
  const fonts = groups.map((gs) => {
    const bf: string[] = [];
    for (let i = 0; i < gs.length; i += 100) {
      const slice = gs.slice(i, i + 100);
      bf.push(
        slice.length +
          " beginbfchar\n" +
          slice
            .map((g) => "<" + hex(g.code) + "> <" + g.unicode + ">")
            .join("\n") +
          "\nendbfchar",
      );
    }
    const map = stream(
      "/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n/CMapName /LocalUnicode def\n/CMapType 2 def\n1 begincodespacerange\n<00> <FF>\nendcodespacerange\n" +
        bf.join("\n") +
        "\nendcmap\nCMapName currentdict /CMap defineresource pop\nend end",
    );
    return add(
      "<< /Type /Font /Subtype /Type3 /FontBBox [-1000 -600 3000 2000] /FontMatrix [.001 0 0 .001 0 0] /Resources << >> /FirstChar 1 /LastChar " +
        gs.length +
        " /Widths [" +
        gs.map((g) => g.width).join(" ") +
        "] /Encoding << /Type /Encoding /Differences [1 " +
        gs.map((g) => "/g" + g.code).join(" ") +
        "] >> /CharProcs << " +
        gs.map((g) => "/g" + g.code + " " + g.proc + " 0 R").join(" ") +
        " >> /ToUnicode " +
        map +
        " 0 R >>",
    );
  });
  const fontDict = add(
    "<< " +
      fonts.map((id, i) => "/F" + i + " " + id + " 0 R").join(" ") +
      " >>",
  );
  const kids = contents.map((id, i) =>
    add(
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 " +
        bounds[i].map(f).join(" ") +
        "] /Resources << /Font " +
        fontDict +
        " 0 R " +
        (backgrounds[i]
          ? "/XObject << /Original " + backgrounds[i] + " 0 R >> "
          : "") +
        ">> /Contents " +
        id +
        " 0 R >>",
    ),
  );
  objs[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  objs[2] =
    "<< /Type /Pages /Count " +
    kids.length +
    " /Kids [" +
    kids.map((n) => n + " 0 R").join(" ") +
    "] >>";
  const parts: (string | Uint8Array)[] = ["%PDF-1.5\n"],
    offsets = [0];
  let bytes = parts[0].length;
  for (let i = 1; i < objs.length; i++) {
    offsets.push(bytes);
    const head = i + " 0 obj\n" + objs[i];
    parts.push(head);
    bytes += head.length;
    const blob = binary.get(i);
    if (blob) {
      parts.push(blob, "\nendstream");
      bytes += blob.length + 10;
    }
    parts.push("\nendobj\n");
    bytes += 8;
  }
  parts.push(
    "xref\n0 " +
      objs.length +
      "\n0000000000 65535 f \n" +
      offsets
        .slice(1)
        .map((n) => String(n).padStart(10, "0") + " 00000 n \n")
        .join("") +
      "trailer\n<< /Size " +
      objs.length +
      " /Root 1 0 R >>\nstartxref\n" +
      bytes +
      "\n%%EOF\n",
  );
  const w = Zotero.getMainWindow() as any;
  await IOUtils.write(
    path,
    new Uint8Array(await new w.Blob(parts).arrayBuffer()),
  );
}
