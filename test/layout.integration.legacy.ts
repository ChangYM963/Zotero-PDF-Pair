import { assert } from "chai";
import { assess, layoutFormatFor, sheetFor } from "../src/modules/pageLayout";
import { digest, edition } from "../src/modules/openaiCache";

describe("Preserve the original page layout", function () {
  this.timeout(90000);

  it("requires exact native IDs in the request and safely separates invalid locations and ambiguous IDs", function () {
    const sheet: any = { anchors: [{ id: "b0" }, { id: "b1" }, { id: "b2" }] };
    const ids = sheet.anchors.map((a: any) => a.id);
    assert.deepEqual(
      layoutFormatFor(ids).schema.properties.blocks.required,
      ids,
    );
    const raw = JSON.stringify({
      blocks: [
        { id: "b0", action: "replace", zh: "有效" },
        { id: "b1", action: "replace", zh: "甲" },
        { id: "b1", action: "note", zh: "乙" },
        { id: "b7", action: "replace", zh: "未知位置" },
      ],
      extras: [
        {
          kind: "label",
          box: [1, 3, 1005, 80],
          source: "Encoder",
          zh: "编码器",
        },
      ],
    });
    const res = assess({ sheet, raw });
    assert.deepEqual(res.missing, ["b1", "b2"]);
    assert.deepEqual(res.unplaced, ["未知位置", "Encoder → 编码器"]);
    assert.equal(res.reply.blocks[0].zh, "有效");
    assert.equal(res.reply.blocks[1].action, "keep");
    assert.isEmpty(res.reply.extras);
    const fixed = assess({
      sheet,
      raw,
      patches: [
        JSON.stringify({
          blocks: {
            b0: { action: "replace", zh: "不应覆盖" },
            b1: { action: "keep", zh: "" },
            b2: { action: "replace", zh: "补译" },
          },
          extras: [],
        }),
      ],
    });
    assert.isEmpty(fixed.missing);
    assert.equal(fixed.reply.blocks[0].zh, "有效");
    assert.equal(fixed.reply.blocks[2].zh, "补译");
    assert.isTrue(assess({ sheet, raw: "!" }).broken);
  });

  it("renders translated columns and caption beside an intact diagram and equation, then rebuilds from cache", async function () {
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
    parent.setField("title", "Layout reference");
    await parent.saveTx();
    const source = await Zotero.Attachments.importFromFile({
      file: PathUtils.join(dir, "openai-layout.pdf"),
      parentItemID: parent.id,
    });
    const ai = (Zotero as any).ZoteroPDFPair.api.openai;
    const win = Zotero.getMainWindow() as any,
      fetch = win.fetch;
    const old = {
      choice: ai.choice,
      pickPage: ai.pickPage,
      getKey: ai.getKey,
      open: ai.open,
      confirmRepair: ai.confirmRepair,
    };
    let calls = 0,
      result = 0;
    const names: Record<string, string> = {
      "Research methods": "研究方法｜版式测试",
      "Learning a routing policy": "3　学习路由策略",
      "The encoder reads":
        "编码器在每一步路由之前读取图。解码器对可选的边评分，并选择下一步动作。保留图示便于核对模块之间的关系。",
      "During training":
        "训练时，我们将预测路径与参考路径进行比较。每个样本都保留自己的边顺序和原始标签。",
      "Figure 1.": "图 1　编码器与解码器之间的信息流。",
      "Evaluating the model": "4　评估模型",
      "We evaluate": "我们在未见过的图上评估模型。箭头表示消息传递方向；",
      "colors distinguish":
        "不同颜色区分编码器与解码器。所有测量使用同一组留出样本。",
    };
    try {
      ai.choice = () => 2;
      ai.pickPage = () => 0;
      ai.confirmRepair = () => true;
      ai.getKey = () => "isolated-test-token";
      ai.open = async (_s: number, r: number) => {
        result = r;
      };
      win.fetch = async (url: string, o: any) => {
        assert.equal(url, "https://api.openai.com/v1/responses");
        const req = JSON.parse(o.body);
        const a = JSON.parse(
          typeof req.input === "string"
            ? req.input
            : req.input[0].content[0].text,
        ).blocks;
        if (!calls)
          assert.isAtLeast(a.length, 4, "native Zotero geometry is used");
        else {
          assert.lengthOf(a, 1, "only the missing source block was resent");
          assert.isString(req.input);
          assert.include(a[0].source, "Figure 1.");
        }
        assert.deepEqual(
          req.text.format.schema.properties.blocks.required,
          a.map((b: any) => b.id),
        );
        const blocks = a.map((b: any) => {
          const zh = Object.entries(names)
            .filter(([k]) => b.source.includes(k))
            .map(([, v]) => v)
            .join("");
          return { id: b.id, action: zh ? "replace" : "keep", zh };
        });
        const extras = [
          {
            source: "Encoder",
            zh: "编码器",
            kind: "label",
            box: [662, 205, 753, 238],
          },
          {
            source: "Decoder",
            zh: "解码器",
            kind: "label",
            box: [662, 337, 753, 369],
          },
        ];
        calls++;
        return {
          ok: true,
          json: async () => ({
            status: "completed",
            usage: { input_tokens: 100, output_tokens: 50 },
            output: [
              {
                type: "message",
                content: [
                  {
                    type: "output_text",
                    text: JSON.stringify({
                      blocks: Object.fromEntries(
                        blocks
                          .filter(
                            (b: any) => calls !== 1 || !b.zh.includes("信息流"),
                          )
                          .map((b: any) => [
                            b.id,
                            { action: b.action, zh: b.zh },
                          ]),
                      ),
                      extras:
                        calls === 1
                          ? [
                              ...extras,
                              {
                                kind: "label",
                                source: "Missing position",
                                zh: "无法定位但已保存",
                                box: [0, -1, 66, 77],
                              },
                            ]
                          : [],
                    }),
                  },
                ],
              },
            ],
          }),
        };
      };
      await ai.process(source.id, true);
      const doc = ai.previewDialog.window.document;
      assert.lengthOf(doc.querySelectorAll("#openai-page-preview img"), 2);
      const imgs = Array.from(
        doc.querySelectorAll("#openai-page-preview img"),
      ) as HTMLImageElement[];
      assert.notEqual(imgs[0].src, imgs[1].src);
      assert.match(imgs[1].src, /^data:image\/png/);
      assert.include(doc.querySelector("header").textContent, "1 段仍为原文");
      await ai.process(source.id, true);
      assert.equal(calls, 1);
      assert.equal(result, 0, "partial page was not published as final");
      await ai.process(source.id, true, false, 0);
      assert.equal(calls, 2);
      await ai.process(source.id, true);
      assert.equal(calls, 2);
      assert.isAbove(result, 0);
      const pdf = await (Zotero as any).PDFWorker.getFullText(
        result,
        null,
        true,
      );
      assert.equal(pdf.totalPages, 1);
      assert.include(pdf.text.replace(/\s/g, ""), "信息流");
      const out = await sheetFor(
        await (Zotero as any).SDT.getReader(result),
        0,
      );
      const inPlace = (label: string, x: number, y: number) =>
        out.anchors.some(
          (a) =>
            a.text.includes(label) &&
            a.lines.some(
              (b) =>
                Math.abs(b[0] * out.pageWidth - x) < 4 &&
                Math.abs((b[1] * out.pageWidth) / out.aspect - y) < 8,
            ),
        );
      assert.isTrue(
        inPlace("编码器", 36, 96),
        "Chinese prose belongs in the original left-hand text block",
      );
      assert.isTrue(
        inPlace("信息流", 282, 244),
        "Chinese caption belongs under the diagram, not in the margin",
      );
      assert.isTrue(
        inPlace("解码器", 348, 193),
        "label stays in its colored diagram box",
      );
      const oldKey = await digest(
        [
          edition,
          "image-v1",
          ai.model(),
          await IOUtils.computeHexDigest(
            await source.getFilePathAsync(),
            "sha256",
          ),
        ].join("|"),
      );
      const part = await digest("page-image:0");
      await IOUtils.writeJSON(
        PathUtils.join(
          Zotero.getProfileDirectory().path,
          "zotero-pdf-pair-openai",
          oldKey + ".json",
        ),
        {
          version: 1,
          parts: { [part]: { text: "旧版已付费缓存", input: 10, output: 5 } },
        },
      );
      ai.getKey = () => {
        throw Error("legacy lookup cannot request credentials");
      };
      await ai.process(source.id, true, true);
      assert.include(
        ai.previewDialog.window.document.querySelector("article").textContent,
        "旧版已付费缓存",
      );
      assert.equal(calls, 2);
    } finally {
      win.fetch = fetch;
      Object.assign(ai, old);
      ai.previewDialog?.window?.close();
      ai.previewDialog = undefined;
    }
  });
});
