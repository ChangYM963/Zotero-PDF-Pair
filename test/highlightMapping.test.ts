import { assert } from "chai";
import { mapHighlight, type TextPage } from "../src/utils/highlightMapping";

function page(
  lines: { s: string; x: number; y: number; end?: boolean }[],
): TextPage {
  return {
    view: [0, 0, 600, 800],
    chars: lines.flatMap((l) =>
      Array.from(l.s, (c, i) => ({
        c,
        inlineRect: [l.x + i * 5, l.y, l.x + i * 5 + 5, l.y + 10],
        lineBreakAfter: i === l.s.length - 1,
        paragraphBreakAfter: i === l.s.length - 1 && !!l.end,
        spaceAfter: c === " ",
      })),
    ),
  };
}

describe("Bilingual text-level alignment", function () {
  it("maps the selected sentence onto differently wrapped target glyphs and ignores another column", function () {
    const s = page([
      { s: "First sentence.", x: 25, y: 500 },
      { s: "More examples.", x: 25, y: 487, end: true },
    ]);
    const t = page([
      { s: "第一句。还有其他", x: 25, y: 500 },
      { s: "例子。", x: 25, y: 487, end: true },
      { s: "不应选择另一个栏。", x: 340, y: 500, end: true },
    ]);
    const mapped = mapHighlight(s, t, [[25, 487, 95, 497]]);
    assert.isOk(mapped);
    assert.equal(mapped!.text.replaceAll(" ", ""), "还有其他例子。");
    assert.equal(mapped!.rects.length, 2);
    assert.isBelow(mapped!.rects[0][0], 100);
  });

  it("never substitutes a whole sentence or paragraph for an unsupported fragment", function () {
    const s = page([{ s: "一些奇妙结果值得研究。", x: 25, y: 500, end: true }]);
    const t = page([
      {
        s: "These results are interesting. We study them.",
        x: 25,
        y: 500,
        end: true,
      },
    ]);
    assert.isNull(mapHighlight(s, t, [[35, 500, 45, 510]]));
    const one = page([
      { s: "The results are interesting.", x: 25, y: 500, end: true },
    ]);
    assert.isNull(mapHighlight(s, one, [[35, 500, 45, 510]]));
    assert.isOk(mapHighlight(s, one, [[25, 500, 80, 510]]));
  });

  it("declines an ambiguous pair or a page without text", function () {
    const original = page([{ s: "Sentence.", x: 25, y: 500, end: true }]);
    const ambiguous = page([
      { s: "第一个候选。", x: 25, y: 500, end: true },
      { s: "第二个候选。", x: 25, y: 500, end: true },
    ]);
    assert.isNull(mapHighlight(original, ambiguous, [[25, 500, 45, 510]]));
    assert.isNull(mapHighlight(original, page([]), [[25, 500, 45, 510]]));
  });

  it("aligns compounds at parallel list boundaries in both directions without matching a modifier alone", function () {
    const zh = page([{ s: "负载测试和系统缓存。", x: 25, y: 500, end: true }]);
    const en = page([{ s: "loads and caches.", x: 25, y: 500, end: true }]);
    const glossary = new Map([
      ["负载", "load"],
      ["测试", "test"],
      ["和", "and"],
      ["系统", "system"],
      ["缓存", "cache"],
    ]);
    const select = (start: number, end: number) => [
      [25 + start * 5, 500, 25 + end * 5, 510],
    ];
    assert.equal(mapHighlight(zh, en, select(0, 4), glossary)?.text, "loads");
    assert.equal(mapHighlight(zh, en, select(5, 9), glossary)?.text, "caches");
    assert.equal(
      mapHighlight(en, zh, select(10, 16), glossary)?.text,
      "系统缓存",
    );
    assert.isNull(mapHighlight(zh, en, select(2, 4), glossary));
    assert.isNull(mapHighlight(zh, en, select(5, 7), glossary));
  });
});
