import { assert } from "chai";
import {
  horizontalRun,
  inlineAtoms,
  physicalRows,
  wrapEnd,
} from "../src/modules/paragraphFlow";

describe("Soft hyphens and inline math in source lines", function () {
  it("accepts the discretionary hyphen bit without treating vertical text as horizontal", function () {
    assert.isTrue(horizontalRun(1));
    assert.isTrue(horizontalRun(0));
    assert.isFalse(horizontalRun(2));
    assert.isFalse(horizontalRun(3));
  });

  it("groups a subscript and citation fragments in the same physical line, preserving the next line and column", function () {
    const rows = physicalRows(
      [
        [0.1, 0.1, 0.22, 0.12],
        [0.225, 0.11, 0.24, 0.122],
        [0.245, 0.101, 0.43, 0.12],
        [0.1, 0.125, 0.43, 0.145],
        [0.65, 0.1, 0.82, 0.12],
      ],
      600,
      800,
    );
    assert.lengthOf(rows, 3);
    assert.deepEqual(rows[0], [0.1, 0.1, 0.43, 0.122]);
    assert.isAtLeast(rows[1][0], 0.6);
    assert.equal(rows[2][1], 0.125);
  });

  it("does not leave a closing punctuation mark or half an English word at the next line start", function () {
    assert.equal(wrapEnd(Array.from("甲乙丙，丁"), 0, 3), 2);
    assert.equal(wrapEnd(Array.from("图 GREAT 层"), 0, 4), 2);
  });

  it("typesets explicit mathematical subscripts while retaining normal identifiers", function () {
    const atoms = inlineAtoms("设 E_ij 和 p_θ，model_name 不变");
    assert.equal(
      atoms
        .filter((a) => a.level < 0)
        .map((a) => a.s)
        .join(""),
      "ijθ",
    );
    assert.include(atoms.map((a) => a.s).join(""), "model_name");
  });
});
