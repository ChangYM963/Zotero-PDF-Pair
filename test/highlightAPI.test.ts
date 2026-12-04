import { assert } from "chai";
import { verifyQuotes } from "../src/modules/highlightAPI";
import type { Word } from "../src/utils/highlightMapping";

function words(text: string): Word[] {
  return Array.from(text, (s, index) => ({
    s,
    index,
    r: [index, 0, index + 1, 1],
    endLine: false,
    endPara: false,
    space: false,
  }));
}

describe("API highlight quotation validation", function () {
  it("accepts disjoint exact spans and rejects invented, duplicate, overlapping and overly broad quotes", function () {
    const src = "我们优先考虑罕见病例和常见病例。",
      target = "Both rare and common cases matter in this study.";
    const context = {
      source: words(src),
      selected: words("罕见病例"),
      target: words(target),
    };
    const excerpt = {
      id: 0,
      source: src,
      selection: [{ start: 6, quote: "罕见病例" }],
      target,
    };
    const result = verifyQuotes(context, excerpt, ["rare", "cases"]);
    assert.deepEqual(
      result?.map((r) => r.map((w) => w.s).join("")),
      ["rare", "cases"],
    );
    for (const bad of [
      [],
      ["rare cases"],
      ["are"],
      ["rare", "rare"],
      [target],
      ["cases", "common cases"],
    ]) {
      assert.isNull(verifyQuotes(context, excerpt, bad));
    }
    const repeated = "cases and cases";
    assert.isNull(
      verifyQuotes(
        { ...context, target: words(repeated) },
        { ...excerpt, target: repeated },
        ["cases"],
      ),
    );
  });
});
