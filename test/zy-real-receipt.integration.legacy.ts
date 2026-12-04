import { assert } from "chai";
import { digest, edition } from "../src/modules/openaiCache";
import { sheetFor } from "../src/modules/pageLayout";

describe("Paid layout receipt offline replay", function () {
  this.timeout(90000);

  it("places both actual model labels in their PDF boxes despite the inaccurate visual coordinates", async function () {
    const dir = String(Zotero.DataDirectory.dir);
    assert.include(dir.replaceAll("\\", "/"), "/.scaffold/test/data");
    const fixture = String(
      Zotero.Prefs.get("pdfPairTest.fixtureDir"),
    ).replaceAll("/", "\\");
    assert.match(fixture, /\\test\\fixtures$/);
    const parent = new Zotero.Item("journalArticle");
    parent.setField("title", "Real response layout replay");
    await parent.saveTx();
    const source = await Zotero.Attachments.importFromFile({
      file: PathUtils.join(fixture, "openai-layout.pdf"),
      parentItemID: parent.id,
    });
    const fp = await digest(
      [
        edition,
        "image-layout-1",
        "gpt-5.4-mini",
        await IOUtils.computeHexDigest(
          await source.getFilePathAsync(),
          "sha256",
        ),
      ].join("|"),
    );
    const receipt = await IOUtils.readJSON(
      PathUtils.join(fixture, "openai-layout-real-receipt.json"),
    );
    const path = PathUtils.join(
      Zotero.getProfileDirectory().path,
      "zotero-pdf-pair-openai",
      fp + ".json",
    );
    await IOUtils.writeJSON(path, {
      version: 1,
      parts: {
        [await digest("page-image:0")]: {
          text: JSON.stringify(receipt),
          input: 3068,
          output: 359,
        },
      },
    });
    const ai = (Zotero as any).ZoteroPDFPair.api.openai;
    const original = { getKey: ai.getKey, request: ai.request, open: ai.open };
    let result = 0;
    try {
      ai.getKey = ai.request = () => {
        throw new Error("No API access permitted in offline receipt replay");
      };
      ai.open = async (_s: number, id: number) => {
        result = id;
      };
      await ai.process(source.id, true);
      assert.isAbove(result, 0);
      const out = await sheetFor(
        await (Zotero as any).SDT.getReader(result),
        0,
      );
      assert.isBelow(out.pageWidth, 512, "no unnecessary note gutter");
      for (const [label, y] of [
        ["编码器", 120],
        ["解码器", 193],
      ] as const)
        assert.isTrue(
          out.anchors.some(
            (a) =>
              a.text.includes(label) &&
              a.lines.some(
                (b) =>
                  Math.abs(b[0] * out.pageWidth - 348) < 4 &&
                  Math.abs((b[1] * out.pageWidth) / out.aspect - y) < 8,
              ),
          ),
          label + " is in its actual figure box",
        );
      await IOUtils.writeJSON(
        PathUtils.join(dir, "offline-replay-result.json"),
        {
          exported: await (
            await Zotero.Items.getAsync(result)
          ).getFilePathAsync(),
        },
      );
    } finally {
      Object.assign(ai, original);
    }
  });
});
