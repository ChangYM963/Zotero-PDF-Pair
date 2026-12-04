import { assert } from "chai";

describe("documentation screenshots", function () {
  it("opens original demo content and settings for documentation capture", async function () {
    if (!Zotero.Prefs.get("pdfPairTest.docs")) return this.skip();
    this.timeout(3600000);
    const dataDir = Zotero.DataDirectory.dir;
    assert.include(dataDir.replaceAll("\\", "/"), "/.scaffold/test/data");
    const root = PathUtils.parent(
      PathUtils.parent(
        String(Zotero.Prefs.get("pdfPairTest.fixtureDir")).replaceAll(
          "/",
          "\\",
        ),
      ),
    );
    const signal = PathUtils.join(dataDir, "docs-command.txt");
    const phase = PathUtils.join(dataDir, "docs-phase.txt");
    await IOUtils.writeUTF8(signal, "");
    async function stage(name: string) {
      if (
        Zotero.Prefs.get("pdfPairTest.docsStage") === "settings" &&
        name !== "settings"
      )
        return;
      await IOUtils.writeUTF8(phase, name);
      for (let i = 0; i < 2400; i++) {
        if ((await IOUtils.readUTF8(signal)).trim() === name) return;
        await Zotero.Promise.delay(400);
      }
      throw new Error("Documentation capture timed out: " + name);
    }
    const api = (Zotero as any).ZoteroPDFPair.api;
    const main = Zotero.getMainWindow() as any;
    Zotero.Prefs.set(
      "pdf2zh.llmApis",
      JSON.stringify([
        {
          service: "openai",
          activate: true,
          apiKey: "",
          apiUrl: "https://api.openai.com/v1",
          model: "gpt-6.1-terra",
        },
        {
          service: "qwenmt",
          activate: true,
          apiKey: "",
          apiUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
          model: "qwen-mt-plus",
        },
      ]),
    );
    Zotero.Prefs.set("pdf2zh.next_service", "qwenmt");
    Zotero.Prefs.set("zotero-pdf-pair.highlightProvider", "openai");
    Zotero.Prefs.set("zotero-pdf-pair.highlightModel", "gpt-5.6-luna");
    Zotero.Prefs.set("zotero-pdf-pair.highlightAPIAuto", false);
    const parent = new Zotero.Item("journalArticle");
    parent.setField("title", "Reading Papers Side by Side · 使用演示");
    parent.setField("date", "2026-12-04");
    await parent.saveTx();
    let prefs: any;
    try {
      const left = await Zotero.Attachments.importFromFile({
        file: PathUtils.join(root, "docs", "demo", "reading-demo-en.pdf"),
        parentItemID: parent.id,
      });
      const right = await Zotero.Attachments.importFromFile({
        file: PathUtils.join(root, "docs", "demo", "reading-demo-zh.pdf"),
        parentItemID: parent.id,
      });
      left.setField("title", "Original PDF · 英文原文");
      await left.saveTx();
      right.setField("title", "ch - 中文译文（演示）");
      await right.saveTx();
      const reader = await Zotero.Reader.open(left.id);
      await reader._initPromise;
      await Zotero.Promise.delay(1800);
      main.document.title = "PDF Pair Documentation — Zotero";
      await stage("reader");
      const opening = api.splitView.handleSplitView(reader);
      for (let i = 0; i < 150; i++) {
        if (
          main.document.querySelector(
            '[data-pdf-pair-picker="true"][data-loading="false"]',
          )
        )
          break;
        await Zotero.Promise.delay(100);
      }
      await stage("picker");
      main.document
        .querySelector(
          `[data-pdf-pair-picker="true"] .command[data-item-id="${right.id}"]`,
        )
        .click();
      await opening;
      await Zotero.Promise.delay(2500);
      await stage("pair");
      api.pdf2zh.configure();
      for (let i = 0; i < 150; i++) {
        prefs = Services.wm.getMostRecentWindow("zotero:pref");
        if (prefs?.document.querySelector("#pair-api-settings[data-bound]"))
          break;
        await Zotero.Promise.delay(100);
      }
      prefs.document.title = "PDF Pair Documentation — 设置";
      await stage("settings");
      prefs.close();
      await reader.close();
    } finally {
      if (prefs && !prefs.closed) prefs.close();
      await parent.eraseTx();
      await IOUtils.writeUTF8(phase, "done");
    }
  });
});
