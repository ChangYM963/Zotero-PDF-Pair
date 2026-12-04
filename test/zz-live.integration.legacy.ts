// Opt-in only. No key, interactive prompt or network request in the ordinary suite.
// Runs in a disposable Zotero profile. The password never enters the shell or disk.
import { assert } from "chai";
import { edition, digest } from "../src/modules/openaiCache";
import { assess } from "../src/modules/pageLayout";

describe("Opt-in live one-page validation", function () {
  it("uses the installed XPI with a user-authorized real response, then reuses it offline", async function () {
    if (!Zotero.Prefs.get("pdfPairTest.liveOnePage")) return this.skip();
    this.timeout(22 * 60 * 1000);
    const dataDir = String(Zotero.DataDirectory.dir);
    assert.include(dataDir.replaceAll("\\", "/"), "/.scaffold/test/data");
    assert.include(
      String(Zotero.getProfileDirectory().path).replaceAll("\\", "/"),
      "/.scaffold/test/profile",
    );
    const fixtureDir = String(
      Zotero.Prefs.get("pdfPairTest.fixtureDir"),
    ).replaceAll("/", "\\");
    assert.match(fixtureDir, /\\test\\fixtures$/);
    const ledger = PathUtils.join(dataDir, "one-page-live-status.json");
    const report = (state: string, details: object = {}) =>
      IOUtils.writeJSON(
        ledger,
        { state, ...details },
        { tmpPath: ledger + ".tmp", flush: true },
      );
    // A failure in an earlier suite must not consume the user's API credits.
    let root = this.test!.parent!;
    while (root.parent) root = root.parent;
    let bad = false;
    root.eachTest((t) => {
      if (t.state === "failed") bad = true;
    });
    if (bad) {
      await report("offline-checks-failed");
      throw new Error("Offline checks failed; no live request.");
    }
    const parent = new Zotero.Item("journalArticle");
    parent.setField("title", "Live layout validation · synthetic sample");
    await parent.saveTx();
    // Same visible sample as the geometry tests, but an independent local
    // document fingerprint. Never change a real attachment or erase paid cache.
    const original = await IOUtils.read(
      PathUtils.join(fixtureDir, "openai-layout.pdf"),
    );
    const tag = new (Zotero.getMainWindow() as any).TextEncoder().encode(
      "\n% Live validation sample " + Date.now() + "\n",
    );
    const bytes = new Uint8Array(original.length + tag.length);
    bytes.set(original);
    bytes.set(tag, original.length);
    const liveFile = PathUtils.join(dataDir, "live-layout-fixture.pdf");
    await IOUtils.write(liveFile, bytes);
    const source = await Zotero.Attachments.importFromFile({
      file: liveFile,
      parentItemID: parent.id,
    });
    const ai = (Zotero as any).ZoteroPDFPair.api.openai,
      win = Zotero.getMainWindow() as any;
    assert.equal(ai.model(), "gpt-5.4-mini");
    const livePath = await source.getFilePathAsync();
    const expectedFp = await digest(
      [
        edition,
        "image-layout-1",
        ai.model(),
        await IOUtils.computeHexDigest(livePath, "sha256"),
      ].join("|"),
    );
    assert.isFalse(
      await IOUtils.exists(
        PathUtils.join(
          Zotero.getProfileDirectory().path,
          "zotero-pdf-pair-openai",
          expectedFp + ".json",
        ),
      ),
      "refuse any cached sample before prompting",
    );
    const before = {
      getKey: ai.getKey,
      choice: ai.choice,
      pickPage: ai.pickPage,
      request: ai.request,
    };
    let calls = 0,
      usage = { input: 0, output: 0 };
    const pwd = { value: "" };
    try {
      await report("awaiting-user");
      win.focus();
      const allowed = Services.prompt.promptPassword(
        win,
        "授权一次 OpenAI 实测",
        "在此输入 OpenAI API Key。点击“确定”仅允许本次实测：向 api.openai.com 发送一张自制测试页及其文字，模型 gpt-5.4-mini，最多 1 次付费请求（输出上限 16000 tokens）。不发送个人文献，不自动重试，Key 不写入文件。取消不会发送。",
        pwd,
      );
      if (!allowed || !pwd.value.trim()) {
        await report("cancelled");
        throw new Error("Live test cancelled; no request.");
      }
      await report("authorized");
      ai.choice = () => 2;
      ai.pickPage = () => 0;
      ai.getKey = () => pwd.value.trim();
      ai.request = async (...args: any[]) => {
        if (calls !== 0) throw new Error("Single-request cap reached.");
        calls++;
        const reply = await before.request(...args);
        usage = { input: reply.input, output: reply.output };
        return reply;
      };
      await ai.process(source.id, true);
      pwd.value = "";
      assert.equal(calls, 1);
      assert.isAbove(usage.input, 0);
      assert.isAbove(usage.output, 0);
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
      const data = await IOUtils.readJSON(
        PathUtils.join(
          Zotero.getProfileDirectory().path,
          "zotero-pdf-pair-openai",
          fp + ".json",
        ),
      );
      const page = assess(
        JSON.parse(data.parts[await digest("page-image:0")].text),
      );
      assert.isFalse(page.broken);
      assert.isEmpty(page.missing, "Model left missing blocks; no paid retry");
      assert.isTrue(
        page.reply.blocks.some(
          (b) => b.action !== "keep" && /[\u3400-\u9fff]/.test(b.zh),
        ),
        "actual English prose translated into Chinese",
      );
      assert.lengthOf(
        ai.previewDialog.window.document.querySelectorAll(
          "#openai-page-preview img",
        ),
        2,
      );
      ai.getKey = () => {
        throw new Error("Offline opening asked for a key");
      };
      await ai.process(source.id, true);
      const child = (await Zotero.Items.getAsync(parent.getAttachments())).find(
        (i) => i.id !== source.id,
      );
      assert.isOk(child);
      const pdf = await (Zotero as any).PDFWorker.getFullText(
        child!.id,
        null,
        true,
      );
      assert.equal(pdf.totalPages, 1);
      assert.match(pdf.text, /[\u3400-\u9fff]/);
      await ai.process(source.id, true);
      assert.equal(calls, 1);
      await report("passed", {
        model: ai.model(),
        calls,
        usage,
        pages: pdf.totalPages,
        unplaced: page.unplaced.length,
        exported: await child!.getFilePathAsync(),
      });
    } catch (e) {
      if (calls || pwd.value)
        await report("failed", {
          calls,
          usage,
          reason: String((e as Error).message)
            .replace(/sk-[\w-]+/g, "[redacted]")
            .slice(0, 180),
        });
      throw e;
    } finally {
      pwd.value = "";
      Object.assign(ai, before);
      ai.previewDialog?.window?.close();
      ai.previewDialog = undefined;
    }
  });
});
