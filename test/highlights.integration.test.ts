import { assert } from "chai";

describe("Bidirectional paired highlights", function () {
  this.timeout(90000);

  it("saves selected text in both languages, updates without duplicates, pauses, and removes only the peer", async function () {
    assert.include(
      String(Zotero.DataDirectory.dir).replaceAll("\\", "/"),
      "/.scaffold/test/data",
    );
    const main = Zotero.getMainWindow() as any,
      factory = (Zotero as any).ZoteroPDFPair.api.splitView;
    const dir = String(Zotero.Prefs.get("pdfPairTest.fixtureDir")).replaceAll(
      "/",
      "\\",
    );
    const parent = new Zotero.Item("journalArticle");
    parent.setField("title", "Bilingual annotations");
    await parent.saveTx();
    const file = (lang: string) =>
      Zotero.Attachments.importFromFile({
        file: PathUtils.join(dir, "highlight-" + lang + ".pdf"),
        parentItemID: parent.id,
      });
    const left = await file("en"),
      right = await file("zh");
    let tab = await factory.openPDFPair(left.id, right.id);
    let s = factory.stateMap.get(tab);
    const reader = (side: string) =>
      factory.getInternalReaderFromBrowser(s[side + "Browser"]);
    const wait = async (fn: () => boolean, desc: string) => {
      for (let i = 0; i < 150; i++) {
        if (fn()) return;
        await Zotero.Promise.delay(80);
      }
      throw Error(
        desc +
          "; " +
          s.controls.textContent +
          "; notes " +
          [left, right]
            .map((x) => x.getAnnotations().map((n: any) => n.annotationText))
            .join(" / "),
      );
    };
    const add = async (side: string, phrase: string, last = false) => {
      const r = reader(side),
        pdf = factory.getPdfViewerFromReader(r).pdfDocument;
      const data = await pdf.getPageData(
        Components.utils.cloneInto({ pageIndex: 0 }, pdf),
      );
      const chars = data.chars.filter((c: any) => !c.ignorable);
      const str = chars.map((c: any) => c.c).join("");
      const start = last ? str.lastIndexOf(phrase) : str.indexOf(phrase);
      assert.isAtLeast(start, 0, "fixture text: " + str);
      const chosen = chars.slice(start, start + phrase.length);
      const boxes = chosen.map((c: any) => c.inlineRect);
      const rect = [
        Math.min(...boxes.map((g: any) => g[0])),
        Math.min(...boxes.map((g: any) => g[1])),
        Math.max(...boxes.map((g: any) => g[2])),
        Math.max(...boxes.map((g: any) => g[3])),
      ];
      const json = {
        type: "highlight",
        color: "#ffd400",
        sortIndex: "00000|000001|00010",
        position: { pageIndex: 0, rects: [rect] },
        text: phrase,
        pageLabel: "1",
        comment: "",
      };
      const obj = Components.utils.cloneInto(
        json,
        s[side + "Browser"].contentWindow,
      );
      return r._annotationManager.addAnnotation(obj).id;
    };
    try {
      await wait(
        () =>
          !!factory.getPdfViewerFromReader(reader("left"))?.pdfDocument &&
          !!factory.getPdfViewerFromReader(reader("right"))?.pdfDocument,
        "PDF engines ready",
      );
      const english = await add("left", "router");
      await wait(
        () =>
          right.getAnnotations().length === 1 &&
          reader("right")._state.annotations.length === 1,
        "English highlight mirrored",
      );
      const chinese = right.getAnnotations()[0];
      assert.equal(chinese.annotationText, "路由器");
      assert.notInclude(chinese.annotationText, "成本");
      assert.notInclude(chinese.annotationText, "router");
      await add("right", "成本");
      await wait(
        () => left.getAnnotations().length === 2,
        "Chinese highlight mirrored",
      );
      assert.isTrue(
        left
          .getAnnotations()
          .some((a: any) => a.annotationText.trim() === "costs"),
      );
      main.Zotero_Tabs.close(tab);
      await wait(() => !factory.stateMap.has(tab), "first pair closed");
      tab = await factory.openPDFPair(left.id, right.id);
      s = factory.stateMap.get(tab);
      await wait(
        () =>
          !!reader("right")?._state?.annotations?.some(
            (a: any) => a.id === chinese.key,
          ),
        "reopened mirror is visible",
      );
      const change = [
        { id: chinese.key, color: "#ff6666", comment: "linked note" },
      ];
      reader("right")._annotationManager.updateAnnotations(
        Components.utils.cloneInto(change, s.rightBrowser.contentWindow),
      );
      await wait(
        () =>
          left
            .getAnnotations()
            .some(
              (a: any) =>
                a.key === english &&
                a.annotationComment === "linked note" &&
                a.annotationColor === "#ff6666",
            ),
        "peer updated",
      );
      assert.equal(right.getAnnotations().length, 2);
      const toggle = s.controls.querySelector('[data-action="highlights"]');
      toggle.click();
      await add("right", "路由器");
      await wait(() => right.getAnnotations().length === 3, "unlinked save");
      assert.equal(left.getAnnotations().length, 2);
      toggle.click();
      reader("right")._annotationManager.deleteAnnotations(
        Components.utils.cloneInto([chinese.key], s.rightBrowser.contentWindow),
      );
      await wait(
        () =>
          left.getAnnotations().length === 1 &&
          right.getAnnotations().length === 2,
        "delete reaches only peer",
      );
      const sourceKey = await add("right", "我们展示针对更多问题");
      await wait(
        () => left.getAnnotations().length === 2,
        "screenshot short phrase mirrored",
      );
      const peer = left
        .getAnnotations()
        .find((n: any) => n.annotationText.includes("show"));
      assert.isOk(peer, "selected English words were found");
      assert.match(peer.annotationText, /we\s+show/i);
      assert.include(peer.annotationText, "problems");
      assert.notMatch(
        peer.annotationText,
        /In this section|distributions|benchmarks|instance sizes|additional numerical results/i,
      );
      const goodPosition = peer.annotationPosition,
        goodText = peer.annotationText;
      assert.isAtLeast(
        JSON.parse(goodPosition).rects.length,
        2,
        "unselected gap remains unpainted",
      );
      peer.annotationText = "Old paragraph-sized mirror";
      peer.annotationPosition = JSON.stringify({
        pageIndex: 0,
        rects: [[36, 285, 440, 310]],
      });
      peer.annotationComment = "retain this note";
      await peer.saveTx();
      const originals = right
        .getAnnotations()
        .find((n: any) => n.key === sourceKey);
      const originalPosition = originals.annotationPosition;
      reader("right").setSelectedAnnotations(
        Components.utils.cloneInto([sourceKey], s.rightBrowser.contentWindow),
      );
      s.activeSide = "right";
      s.controls.querySelector('[data-action="repair-highlight"]').click();
      await wait(
        () => peer.annotationText === goodText,
        "old mirror was narrowed",
      );
      assert.equal(peer.annotationPosition, goodPosition);
      assert.equal(peer.annotationComment, "retain this note");
      assert.equal(originals.annotationPosition, originalPosition);
      assert.equal(
        left.getAnnotations().length,
        2,
        "repair reuses the existing annotation",
      );
      // Reproduce the second screenshot: two individually selected technical
      // terms, and an annotation left unpaired by a previous version.
      await add("right", "基准测试");
      await wait(
        () =>
          left
            .getAnnotations()
            .some((n: any) => n.annotationText === "benchmarks"),
        "benchmark compound mirrored",
      );
      toggle.click();
      const missed = await add("right", "问题实例");
      await wait(
        () => right.getAnnotations().some((n: any) => n.key === missed),
        "saved unpaired source",
      );
      const count = left.getAnnotations().length;
      toggle.click();
      reader("right").setSelectedAnnotations(
        Components.utils.cloneInto([missed], s.rightBrowser.contentWindow),
      );
      s.activeSide = "right";
      const repair = s.controls.querySelector(
        '[data-action="repair-highlight"]',
      );
      repair.click();
      await wait(
        () =>
          left
            .getAnnotations()
            .some((n: any) => n.annotationText === "instance"),
        "missing peer filled in from stored highlight",
      );
      repair.click();
      await wait(
        () => s.controls.textContent.includes("已按选中范围修正"),
        "repeat repair completed",
      );
      assert.equal(left.getAnnotations().length, count + 1);
      await add("right", "基准测试和问题实例");
      await wait(
        () =>
          left
            .getAnnotations()
            .some(
              (n: any) =>
                n.annotationText.replace(/\s+/g, " ").trim() ===
                "benchmarks and instance",
            ),
        "cross-line list mapped",
      );
      const cross = left
        .getAnnotations()
        .find(
          (n: any) =>
            n.annotationText.replace(/\s+/g, " ").trim() ===
            "benchmarks and instance",
        );
      assert.equal(JSON.parse(cross.annotationPosition).rects.length, 2);
      const savedFetch = main.fetch;
      let requests = 0;
      let reply = "invented target";
      let expectedEffort: string | undefined = "low";
      let expectedModel = "gpt-5.6-luna";
      let expectedBase = "https://api.openai.com/v1";
      let expectedKey = "fake-align";
      const modelPref = "zotero-pdf-pair.highlightModel",
        providerPref = "zotero-pdf-pair.highlightProvider",
        effortPref = "zotero-pdf-pair.highlightReasoningEffort",
        autoPref = "zotero-pdf-pair.highlightAPIAuto";
      try {
        Zotero.Prefs.set(
          "pdf2zh.llmApis",
          JSON.stringify([
            {
              service: "openai",
              activate: true,
              apiKey: "fake-align",
              apiUrl: "https://api.openai.com/v1",
              model: "different-fulltext-model",
            },
            {
              service: "gemini",
              activate: true,
              apiKey: "fake-gemini-align",
              apiUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
              model: "gemini-3.8-flash",
            },
            {
              service: "qwenmt",
              activate: true,
              apiKey: "fake-qwen-align",
              apiUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
              model: "qwen-mt-plus",
            },
          ]),
        );
        main.fetch = async (url: string, opts: any) => {
          assert.equal(url, expectedBase + "/chat/completions");
          assert.equal(opts.headers.Authorization, "Bearer " + expectedKey);
          assert.equal(opts.redirect, "error");
          const payload = JSON.parse(opts.body);
          assert.equal(payload.model, expectedModel);
          assert.equal(payload.reasoning_effort, expectedEffort);
          const rows = JSON.parse(payload.messages[1].content);
          assert.lengthOf(rows, 1);
          assert.equal(rows[0].selection[0].quote, "基准测试");
          assert.include(rows[0].target, "benchmarks");
          assert.notInclude(opts.body, "instance sizes");
          assert.notInclude(opts.body, "fake-align");
          assert.notInclude(opts.body, expectedKey);
          requests++;
          return new main.Response(
            JSON.stringify({
              choices: [
                {
                  finish_reason: "stop",
                  message: {
                    content: JSON.stringify({
                      matches: [{ id: 0, quotes: [reply] }],
                    }),
                  },
                },
              ],
            }),
          );
        };
        const before = left.getAnnotations().length;
        const loose = await add("right", "基准测试", true);
        await wait(
          () => s.controls.textContent.includes("未找到可靠对应文字"),
          "offline miss is reported",
        );
        assert.equal(requests, 0);
        reader("right").setSelectedAnnotations(
          Components.utils.cloneInto([loose], s.rightBrowser.contentWindow),
        );
        s.activeSide = "right";
        const apiButton = s.controls.querySelector(
          '[data-action="api-highlight"]',
        );
        apiButton.click();
        await wait(
          () =>
            requests === 1 &&
            s.controls.textContent.includes("没有找到足够明确"),
          "fabricated quote rejected",
        );
        assert.equal(left.getAnnotations().length, before);
        reply = "benchmarks";
        apiButton.click();
        await wait(
          () =>
            left.getAnnotations().length === before + 1 &&
            s.controls.textContent.includes("已补上"),
          "model quote becomes a native highlight",
        );
        assert.equal(requests, 2);
        apiButton.click();
        await wait(
          () => s.controls.textContent.includes("已按选中范围修正"),
          "cached result reused",
        );
        assert.equal(requests, 2);
        Zotero.Prefs.set(effortPref, "high");
        expectedEffort = "high";
        apiButton.click();
        await wait(
          () =>
            requests === 3 &&
            s.controls.textContent.includes("已按选中范围修正"),
          "higher effort makes a new request for the same phrase",
        );
        apiButton.click();
        await wait(
          () => s.controls.textContent.includes("已按选中范围修正"),
          "higher effort result is cached",
        );
        assert.equal(requests, 3);
        Zotero.Prefs.set(effortPref, "default");
        expectedEffort = undefined;
        apiButton.click();
        await wait(
          () =>
            requests === 4 &&
            s.controls.textContent.includes("已按选中范围修正"),
          "API default omits the effort parameter",
        );
        for (const [provider, model, base, key] of [
          [
            "gemini",
            "gemini-3.8-flash",
            "https://generativelanguage.googleapis.com/v1beta/openai",
            "fake-gemini-align",
          ],
          [
            "qwen",
            "qwen-plus",
            "https://dashscope.aliyuncs.com/compatible-mode/v1",
            "fake-qwen-align",
          ],
        ]) {
          Zotero.Prefs.set(providerPref, provider);
          Zotero.Prefs.set(modelPref, model);
          expectedModel = model;
          expectedBase = base;
          expectedKey = key;
          const count = requests;
          apiButton.click();
          await wait(
            () =>
              requests === count + 1 &&
              s.controls.textContent.includes("已按选中范围修正"),
            provider + " aligns existing annotation",
          );
          assert.equal(left.getAnnotations().length, before + 1);
          apiButton.click();
          await Zotero.Promise.delay(250);
          await wait(
            () => s.controls.textContent.includes("已按选中范围修正"),
            provider + " cached alignment",
          );
          assert.equal(requests, count + 1);
        }
        Zotero.Prefs.clear(providerPref);
        Zotero.Prefs.clear(modelPref);
        expectedModel = "gpt-5.6-luna";
        expectedBase = "https://api.openai.com/v1";
        expectedKey = "fake-align";
        Zotero.Prefs.clear(effortPref);
        expectedEffort = "low";
        Zotero.Prefs.set(autoPref, true);
        await add("right", "基准测试", true);
        await wait(
          () => left.getAnnotations().length === before + 2,
          "automatic fallback reuses the cached semantic match",
        );
        assert.equal(requests, 6);
        await add("left", "router");
        await wait(
          () =>
            left.getAnnotations().length === before + 3 &&
            right
              .getAnnotations()
              .filter((a: any) => a.annotationText === "路由器").length >= 2,
          "offline hits with API enabled",
        );
        assert.equal(requests, 6);
      } finally {
        main.fetch = savedFetch;
        for (const pref of [
          "pdf2zh.llmApis",
          autoPref,
          modelPref,
          effortPref,
          providerPref,
        ])
          Zotero.Prefs.clear(pref);
      }
    } catch (e) {
      throw Error(
        String(e) +
          "; " +
          String((e as any).stack) +
          "; " +
          s.controls.textContent,
      );
    } finally {
      main.Zotero_Tabs.close(tab);
    }
  });
});
