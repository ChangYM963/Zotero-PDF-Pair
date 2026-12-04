import { assert } from "chai";

describe("PDF2zh single-language translation in the original pair reader", function () {
  this.timeout(120000);

  it("requests mono only, attaches under the source, opens two PDFs, and reuses the translation", async function () {
    assert.include(
      String(Zotero.DataDirectory.dir).replaceAll("\\", "/"),
      "/.scaffold/test/data",
    );
    const win = Zotero.getMainWindow() as any,
      api = (Zotero as any).ZoteroPDFPair.api;
    const dir = String(Zotero.Prefs.get("pdfPairTest.fixtureDir")).replaceAll(
      "/",
      "\\",
    );
    const parent = new Zotero.Item("journalArticle");
    parent.setField("title", "Paired paper");
    await parent.saveTx();
    const original = await Zotero.Attachments.importFromFile({
      file: PathUtils.join(dir, "original.pdf"),
      parentItemID: parent.id,
    });
    const translated = await IOUtils.read(
      PathUtils.join(dir, "translation.pdf"),
    );
    let submits = 0,
      polls = 0,
      stem = "";
    let expectedProvider = "siliconflowfree";
    let expectedEffort = "high";
    let expectedModel = "gpt-6.1-terra";
    const old = win.fetch;
    const url = "http://127.0.0.1:19847";
    Zotero.Prefs.set("pdf2zh.new_serverip", url);
    Zotero.Prefs.set("pdf2zh.next_service", "siliconflowfree");
    win.fetch = async (raw: any, opts: any) => {
      const req = String(raw);
      const json = (v: any) =>
        new win.Response(JSON.stringify(v), { status: 200 });
      if (req === url + "/health")
        return json({ status: "ok", message: "PDF2zh Server is running" });
      if (req === url + "/translate") {
        submits++;
        const body = JSON.parse(opts.body);
        assert.equal(body.engine, "pdf2zh_next");
        assert.equal(body.next_service, expectedProvider);
        assert.equal(body.targetLang, "zh-CN");
        assert.isTrue(body.noDual);
        assert.isTrue(body.mono);
        for (const k of [
          "dual",
          "noMono",
          "crop_compare",
          "compare",
          "mono_cut",
          "dual_cut",
        ])
          assert.isFalse(body[k], k);
        if (expectedProvider === "openai") {
          assert.equal(
            body.llm_api.extraData.openai_send_reasoning_effort,
            expectedEffort !== "default",
          );
          assert.equal(
            body.llm_api.extraData.openai_reasoning_effort,
            expectedEffort === "default" ? "medium" : expectedEffort,
          );
          assert.equal(body.llm_api.model, expectedModel);
          assert.match(body.llm_api.apiUrl, /^http:\/\/127\.0\.0\.1:\d+\/v1$/);
          assert.notInclude(opts.body, "fake-batch-key");
        } else if (expectedProvider === "qwenmt") {
          assert.equal(body.llm_api.service, "qwenmt");
          assert.equal(body.llm_api.model, expectedModel);
          assert.match(body.llm_api.apiUrl, /^http:\/\/127\.0\.0\.1:\d+\/v1$/);
          assert.notProperty(
            body.llm_api.extraData,
            "openai_send_reasoning_effort",
          );
        } else {
          assert.notProperty(body, "llm_api");
        }
        assert.match(body.fileContent, /^data:application\/pdf;base64,/);
        assert.notInclude(opts.body, "fake-provider-key");
        stem = body.fileName.slice(0, -4);
        return json({ status: "accepted", taskId: "sample" });
      }
      if (req === url + "/api/tasks") {
        polls++;
        return json({
          tasks: [
            polls === 1
              ? { taskId: "sample", active: true, progress: 40 }
              : {
                  taskId: "sample",
                  active: false,
                  finished: true,
                  fileList: [stem + ".no_watermark.zh-CN.mono.pdf"],
                },
          ],
        });
      }
      if (
        req ===
        url + "/translatedFile/" + stem + ".no_watermark.zh-CN.mono.pdf"
      )
        return new win.Response(translated);
      throw Error("Unexpected network destination " + req);
    };
    try {
      await api.pdf2zh.run(original.id);
      const children = parent.getAttachments();
      assert.lengthOf(children, 2);
      const right = Zotero.Items.get(
        children.find((id: number) => id !== original.id),
      );
      assert.match(String(right.getField("title")), /^ch - /);
      assert.match(
        String(right.getField("url")),
        /^urn:zotero-pdf-pair:pdf2zh:/,
      );
      assert.equal(
        await IOUtils.computeHexDigest(
          await right.getFilePathAsync(),
          "sha256",
        ),
        await IOUtils.computeHexDigest(
          PathUtils.join(dir, "translation.pdf"),
          "sha256",
        ),
      );
      const state = Array.from(api.splitView.stateMap.values()).find(
        (s: any) => s.leftItemID === original.id && s.rightItemID === right.id,
      );
      assert.isOk(
        state,
        "English source and Chinese output opened in the expected panes",
      );
      await api.pdf2zh.run(original.id);
      assert.equal(submits, 1);
      assert.lengthOf(parent.getAttachments(), 2);
      const anotherPaper = async (title: string) => {
        const item = new Zotero.Item("journalArticle");
        item.setField("title", title);
        await item.saveTx();
        const pdf = await Zotero.Attachments.importFromFile({
          file: PathUtils.join(dir, "original.pdf"),
          parentItemID: item.id,
        });
        return { item, pdf };
      };
      const missing = await anotherPaper("Missing local file");
      missing.pdf.attachmentPath = "storage:missing-file.pdf";
      await missing.pdf.saveTx();
      const second = await anotherPaper("New translation");
      const third = await anotherPaper("Another new translation");
      const tabs = api.splitView.stateMap.size;
      api.pdf2zh.saveSettings(
        "openai",
        "gpt-6.1-terra",
        "fake-batch-key",
        "high",
      );
      expectedProvider = "openai";
      const report = await api.pdf2zh.batch([
        parent,
        original,
        right,
        missing.item,
        second.item,
        third.pdf,
      ]);
      assert.deepEqual(report, {
        created: 2,
        reused: 1,
        skipped: 1,
        failed: 1,
        remaining: 0,
      });
      assert.equal(
        submits,
        3,
        "batch selection of parent and children reuses the original once",
      );
      assert.lengthOf(second.item.getAttachments(), 2);
      assert.lengthOf(third.item.getAttachments(), 2);
      assert.equal(
        api.splitView.stateMap.size,
        tabs,
        "batch does not open a tab for each paper",
      );
      for (const [service, model] of [
        ["gemini", "gemini-3.8-flash"],
        ["qwenmt", "qwen-mt-plus"],
        ["qwenmt", "qwen-mt-flash"],
      ]) {
        expectedProvider = service === "gemini" ? "openai" : "qwenmt";
        expectedEffort = "default";
        expectedModel = model;
        api.pdf2zh.saveSettings(service, model, "fake-provider-key", "default");
        const sample = await anotherPaper(service + model);
        assert.equal(await api.pdf2zh.run(sample.pdf.id, false), "created");
        assert.lengthOf(sample.item.getAttachments(), 2);
        const count = submits;
        assert.equal(await api.pdf2zh.run(sample.pdf.id, false), "reused");
        assert.equal(submits, count);
      }
    } finally {
      win.fetch = old;
      Zotero.Prefs.clear("pdf2zh.new_serverip");
      Zotero.Prefs.clear("pdf2zh.next_service");
      Zotero.Prefs.clear("pdf2zh.next_serviceSelect");
      Zotero.Prefs.clear("pdf2zh.llmApis");
    }
  });
});
