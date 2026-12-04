import { assert } from "chai";
import { edition, digest } from "../src/modules/openaiCache";

describe("Optional local, offline cached-page layout review", function () {
  this.timeout(180000);

  it("reflows the selected previously translated page without requesting credentials or sending any request", async function () {
    if (!Zotero.Prefs.get("pdfPairTest.localPage")) return this.skip();
    const data = String(Zotero.DataDirectory.dir);
    assert.include(data.replaceAll("\\", "/"), "/.scaffold/test/data");
    const root = PathUtils.join(
      PathUtils.parent(PathUtils.parent(data)),
      "layout-review",
    );
    const meta = await IOUtils.readJSON(PathUtils.join(root, "input.json"));
    const parent = new Zotero.Item("journalArticle");
    parent.setField("title", "Isolated local paper layout review");
    await parent.saveTx();
    const source = await Zotero.Attachments.importFromFile({
      file: PathUtils.join(root, "source.pdf"),
      parentItemID: parent.id,
    });
    const ai = (Zotero as any).ZoteroPDFPair.api.openai;
    const fp = await digest(
      [
        edition,
        "image-layout-1",
        ai.model(),
        await IOUtils.computeHexDigest(
          await source.getFilePathAsync(),
          "sha256",
        ),
      ].join("|"),
    );
    assert.equal(fp, meta.fingerprint);
    const dir = PathUtils.join(
      Zotero.getProfileDirectory().path,
      "zotero-pdf-pair-openai",
    );
    await IOUtils.makeDirectory(dir, { ignoreExisting: true });
    await IOUtils.writeJSON(PathUtils.join(dir, fp + ".json"), {
      version: 1,
      parts: { [await digest("page-image:" + meta.page)]: meta.part },
    });
    const old = {
      getKey: ai.getKey,
      choice: ai.choice,
      request: ai.request,
      chooseExisting: ai.chooseExisting,
      pickExport: ai.pickExport,
    };
    const output = await IOUtils.createUniqueFile(root, "review-target.pdf");
    await IOUtils.remove(output);
    try {
      ai.getKey =
        ai.request =
        ai.choice =
        ai.chooseExisting =
          () => {
            throw new Error("Offline-only layout attempted a paid flow");
          };
      ai.pickExport = () => output;
      await ai.process(source.id, true, false, undefined, true);
      const doc = ai.previewDialog.window.document;
      assert.include(
        doc.querySelector("header").textContent,
        "输入 0 / 输出 0",
      );
      const btn = Array.from(doc.querySelectorAll("button")).find((b: any) =>
        b.textContent.includes("另存"),
      ) as HTMLButtonElement;
      assert.isOk(btn);
      btn.click();
      for (
        let i = 0;
        i < 300 && (!(await IOUtils.exists(output)) || btn.disabled);
        i++
      )
        await Zotero.Promise.delay(100);
      assert.isTrue(await IOUtils.exists(output));
      assert.isFalse(btn.disabled);
      await IOUtils.writeJSON(PathUtils.join(root, "rendered.json"), {
        page: meta.page,
        file: output,
      });
    } finally {
      Object.assign(ai, old);
      ai.previewDialog?.window?.close();
      ai.previewDialog = undefined;
    }
  });
});
