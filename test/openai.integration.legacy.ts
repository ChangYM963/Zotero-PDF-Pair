import { assert } from "chai";
import { chunks, parseResponse } from "../src/modules/openaiCache";

describe("OpenAI translation and offline reuse", function () {
  this.timeout(90000);

  it("rejects truncated/refused replies and preserves text at long chunk boundaries", function () {
    for (const obj of [
      { status: "incomplete", output: [] },
      {
        status: "completed",
        output: [{ type: "message", content: [{ type: "refusal" }] }],
      },
    ])
      assert.throws(() => parseResponse(obj));
    const s = "长".repeat(4999) + "🪶" + "长".repeat(5010);
    const parts = chunks(s);
    assert.equal(parts.join(""), s);
    assert.isTrue(parts.every((p) => p.length <= 5000));
  });

  it("meters a preview once, resumes an interrupted run and opens the saved Chinese PDF offline", async function () {
    assert.include(
      String(Zotero.DataDirectory.dir).replaceAll("\\", "/"),
      "/.scaffold/test/data",
    );
    assert.include(
      String(Zotero.getProfileDirectory().path).replaceAll("\\", "/"),
      "/.scaffold/test/profile",
    );
    const dir = String(Zotero.Prefs.get("pdfPairTest.fixtureDir")).replaceAll(
      "/",
      "\\",
    );
    assert.match(dir, /\\test\\fixtures$/);
    const parent = new Zotero.Item("journalArticle");
    parent.setField("title", "OpenAI translation fixture");
    await parent.saveTx();
    const source = await Zotero.Attachments.importFromFile({
      file: PathUtils.join(dir, "original.pdf"),
      parentItemID: parent.id,
    });
    const youdao = await Zotero.Attachments.importFromFile({
      file: PathUtils.join(dir, "translation.pdf"),
      parentItemID: parent.id,
      title: "ch - Existing translation",
    });
    const ai = (Zotero as any).ZoteroPDFPair.api.openai;
    const win = Zotero.getMainWindow() as any;
    const fetch = win.fetch;
    const original = {
      choice: ai.choice,
      pickPage: ai.pickPage,
      getKey: ai.getKey,
      preview: ai.preview,
      open: ai.open,
      chooseExisting: ai.chooseExisting,
    };
    let mode = 2,
      calls = 0,
      fail = 0,
      chooseOld = true,
      preview = "",
      keys = 0,
      last = 0;
    const requests: string[] = [];
    try {
      win.fetch = async (url: string, opts: any) => {
        assert.equal(url, "https://api.openai.com/v1/responses");
        assert.equal(opts.redirect, "error");
        assert.equal(opts.headers.Authorization, "Bearer isolated-test-token");
        const body = JSON.parse(opts.body);
        assert.isFalse(body.store);
        assert.isString(body.input);
        assert.isUndefined(body.previous_response_id);
        calls++;
        requests.push(body.input);
        if (calls === fail) return { ok: false, status: 429 };
        return {
          ok: true,
          json: async () => ({
            status: "completed",
            usage: { input_tokens: 50, output_tokens: 30 },
            output: [
              {
                type: "message",
                content: [
                  {
                    type: "output_text",
                    text:
                      "缓存译文第 " +
                      calls +
                      " 段。图 1 表示结果。\\n第二段含可检索文字。".replace(
                        "\\n",
                        "\n",
                      ),
                  },
                ],
              },
            ],
          }),
        };
      };
      ai.chooseExisting = (items: any[]) =>
        chooseOld ? items.findIndex((i) => i.id === youdao.id) : -1;
      ai.open = async (_s: number, t: number) => {
        assert.equal(_s, source.id);
        last = t;
      };
      ai.choice = () => mode;
      ai.pickPage = () => 0;
      ai.getKey = () => {
        keys++;
        return "isolated-test-token";
      };
      ai.preview = (s: string) => {
        preview = s;
      };
      await ai.process(source.id);
      assert.equal(last, youdao.id);
      assert.equal(calls, 0);
      assert.equal(keys, 0);
      chooseOld = false;
      await ai.process(source.id);
      assert.equal(calls, 1);
      assert.include(preview, "缓存译文");
      assert.lengthOf(parent.getAttachments(), 2);
      mode = 0;
      fail = 3;
      let err = "";
      try {
        await ai.process(source.id);
      } catch (e) {
        err = String(e);
      }
      assert.include(err, "429");
      assert.equal(calls, 3);
      assert.lengthOf(parent.getAttachments(), 2);
      await ai.process(source.id);
      assert.equal(calls, 7, "only the failed segment was resent");
      assert.equal(requests.filter((x) => x === requests[0]).length, 1);
      assert.equal(requests.filter((x) => x === requests[1]).length, 1);
      const child = await Zotero.Items.getAsync(last);
      assert.equal(child.parentID, parent.id);
      const pdf = await (Zotero as any).PDFWorker.getFullText(
        child.id,
        null,
        true,
      );
      assert.equal(
        pdf.totalPages,
        6,
        "exactly one output page per source page",
      );
      for (const label of ["1", "2", "4", "5", "6", "7"])
        assert.include(
          pdf.text.replace(/\s/g, ""),
          "缓存译文第" + label + "段",
        );
      assert.lengthOf(parent.getAttachments(), 3);
      const savedKeyCount = keys;
      win.fetch = () => {
        throw new Error("offline");
      };
      await ai.process(source.id);
      assert.equal(last, child.id);
      assert.equal(keys, savedKeyCount);
      assert.equal(calls, 7);
      assert.lengthOf(parent.getAttachments(), 3);
      child.deleted = true;
      await child.saveTx();
      await ai.process(source.id);
      assert.notEqual(
        last,
        child.id,
        "cached segments can rebuild a missing attachment offline",
      );
      assert.equal(keys, savedKeyCount);
      assert.equal(calls, 7);
    } catch (e) {
      throw new Error(
        "API integration (" +
          calls +
          " calls): " +
          String(e) +
          " @ " +
          String((e as any)?.stack || "").slice(0, 1100),
      );
    } finally {
      win.fetch = fetch;
      Object.assign(ai, original);
    }
  });

  it("previews a selected scanned figure page and reuses its image translation without charging again", async function () {
    assert.include(
      String(Zotero.DataDirectory.dir).replaceAll("\\", "/"),
      "/.scaffold/test/data",
    );
    const dir = String(Zotero.Prefs.get("pdfPairTest.fixtureDir")).replaceAll(
      "/",
      "\\",
    );
    assert.match(dir, /\\test\\fixtures$/);
    const parent = new Zotero.Item("journalArticle");
    parent.setField("title", "Raster chart fixture");
    await parent.saveTx();
    const source = await Zotero.Attachments.importFromFile({
      file: PathUtils.join(dir, "openai-charts.pdf"),
      parentItemID: parent.id,
    });
    const ai = (Zotero as any).ZoteroPDFPair.api.openai,
      win = Zotero.getMainWindow() as any;
    const old = {
      pickPage: ai.pickPage,
      choice: ai.choice,
      getKey: ai.getKey,
      open: ai.open,
    };
    const fetch = win.fetch;
    let calls = 0,
      keys = 0,
      mode = 2,
      result = 0;
    try {
      win.fetch = async (url: string, options: any) => {
        assert.equal(url, "https://api.openai.com/v1/responses");
        const body = JSON.parse(options.body);
        const image = body.input[0].content.find(
          (c: any) => c.type === "input_image",
        );
        assert.equal(image.detail, "high");
        assert.match(image.image_url, /^data:image\/jpeg;base64,\/9j/);
        assert.isAbove(image.image_url.length, 4000);
        assert.equal(body.text.format.name, "translated_page_layout");
        calls++;
        return {
          ok: true,
          json: async () => ({
            status: "completed",
            usage: { input_tokens: 90, output_tokens: 35 },
            output: [
              {
                type: "message",
                content: [
                  {
                    type: "output_text",
                    text: JSON.stringify({
                      blocks: JSON.parse(
                        body.input[0].content[0].text,
                      ).blocks.map((b: any) => ({
                        id: b.id,
                        action: "keep",
                        zh: "",
                      })),
                      extras: [
                        {
                          kind: "caption",
                          box: [65, 606, 825, 641],
                          source: "Figure. Accuracy before and after training.",
                          zh: "图：训练前后准确率。",
                        },
                        {
                          kind: "label",
                          box: [459, 500, 542, 534],
                          source: "After",
                          zh: "训练后",
                        },
                      ],
                    }),
                  },
                ],
              },
            ],
          }),
        };
      };
      ai.pickPage = () => 1;
      ai.choice = () => mode;
      ai.getKey = () => {
        keys++;
        return "isolated-test-token";
      };
      ai.open = async (_: number, r: number) => {
        result = r;
      };
      let scanError = "";
      try {
        await ai.process(source.id, false);
      } catch (e) {
        scanError = String(e);
      }
      assert.include(scanError, "OCR");
      assert.equal(calls, 0);
      await ai.process(source.id, true);
      assert.equal(calls, 1);
      assert.equal(keys, 1);
      const doc = ai.previewDialog.window.document;
      assert.isOk(doc.querySelector("#openai-page-preview img"));
      assert.include(
        doc.querySelector("#openai-page-preview header").textContent,
        "第 2 页",
      );
      await ai.process(source.id, true);
      assert.equal(calls, 1);
      assert.equal(keys, 1);
      mode = 0;
      await ai.process(source.id, true);
      assert.equal(calls, 2);
      assert.isAbove(result, 0);
      assert.lengthOf(parent.getAttachments(), 2);
      const pdf = await (Zotero as any).PDFWorker.getFullText(
        result,
        null,
        true,
      );
      assert.equal(pdf.totalPages, 2);
      assert.include(pdf.text.replace(/\s/g, ""), "训练后");
      await ai.process(source.id, true);
      assert.equal(calls, 2);
    } catch (e) {
      throw new Error(
        "Chart integration (" +
          calls +
          " calls): " +
          String(e) +
          " " +
          String((e as any)?.stack || "").slice(0, 500),
      );
    } finally {
      win.fetch = fetch;
      Object.assign(ai, old);
      ai.previewDialog?.window?.close();
      ai.previewDialog = undefined;
    }
  });
});
