import { assert } from "chai";
import { config } from "../package.json";

describe("official multi-provider transport", function () {
  this.timeout(40000);

  it("routes separate keys, relays MT options, validates endpoints and cleans up local tokens", async function () {
    assert.include(
      String(Zotero.DataDirectory.dir).replaceAll("\\", "/"),
      "/.scaffold/test/data",
    );
    const main = Zotero.getMainWindow() as any;
    const originalFetch = main.fetch;
    const originalEntries = Zotero.Prefs.get("pdf2zh.llmApis");
    const { AddonManager } = ChromeUtils.importESModule(
      "resource://gre/modules/AddonManager.sys.mjs",
    );
    const installed = await AddonManager.getAddonByID(config.addonID);
    const context: any = { Zotero, ChromeUtils, Services, Cc, Ci };
    Services.scriptloader.loadSubScript(
      installed.getResourceURI("content/scripts/official-openai.js").spec,
      context,
    );
    const bridge = context.PDF2zhOfficial;
    const entries = [
      {
        service: "openai",
        activate: true,
        apiKey: "test-openai-only",
        model: "gpt-6.1-terra",
        apiUrl: "https://api.openai.com/v1",
      },
      {
        service: "gemini",
        activate: true,
        apiKey: "test-gemini-only",
        model: "gemini-3.8-flash",
        apiUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
      },
      {
        service: "qwenmt",
        activate: true,
        apiKey: "test-qwen-only",
        model: "qwen-mt-plus",
        apiUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
        extraData: {
          ali_domains: "Academic machine learning papers.",
          pair_qwen_terms: "benchmark = 基准测试",
        },
      },
    ];
    const requests: any[] = [];
    try {
      Zotero.Prefs.set("pdf2zh.llmApis", JSON.stringify(entries));
      main.fetch = async (url: string, options: any) => {
        const entry = entries.find(
          (e) => url === e.apiUrl + "/chat/completions",
        );
        assert.isOk(entry, "only official destinations");
        assert.equal(options.headers.Authorization, "Bearer " + entry!.apiKey);
        assert.equal(options.redirect, "error");
        assert.equal(options.credentials, "omit");
        entries.forEach((e) => assert.notInclude(options.body, e.apiKey));
        const payload = JSON.parse(options.body);
        requests.push({ url, payload });
        const content = payload.response_format
          ? JSON.stringify({ matches: [{ id: 0, quotes: ["benchmarks"] }] })
          : "你好。";
        return new main.Response(
          JSON.stringify({
            choices: [{ finish_reason: "stop", message: { content } }],
          }),
        );
      };
      for (const entry of entries) {
        await bridge.withService(
          entry.service,
          entry,
          "http://127.0.0.1:8890",
          async (safe: any) => {
            assert.notEqual(safe.apiKey, entry.apiKey);
            assert.match(safe.apiUrl, /^http:\/\/127\.0\.0\.1:\d+\/v1$/);
            assert.equal(
              safe.service,
              entry.service === "qwenmt" ? "qwenmt" : "openai",
            );
            const body: any = {
              model: entry.model,
              messages: [{ role: "user", content: "Hello." }],
            };
            if (entry.service === "qwenmt")
              body.translation_options = {
                source_lang: "English",
                target_lang: "Chinese",
              };
            const denied = await Zotero.HTTP.request(
              "POST",
              safe.apiUrl + "/chat/completions",
              {
                headers: {
                  "Content-Type": "application/json",
                  Authorization: "Bearer incorrect",
                },
                body: JSON.stringify(body),
                successCodes: false,
              },
            );
            assert.equal(denied.status, 403);
            const response = await Zotero.HTTP.request(
              "POST",
              safe.apiUrl + "/chat/completions",
              {
                headers: {
                  "Content-Type": "application/json",
                  Authorization: "Bearer " + safe.apiKey,
                },
                body: JSON.stringify(body),
              },
            );
            assert.equal(
              JSON.parse(response.responseText).choices[0].message.content,
              "你好。",
            );
          },
        );
      }
      assert.lengthOf(requests, 3);
      const mt = requests[2].payload;
      assert.equal(mt.messages.length, 1);
      assert.deepEqual(mt.translation_options.terms, [
        { source: "benchmark", target: "基准测试" },
      ]);
      assert.equal(
        mt.translation_options.domains,
        "Academic machine learning papers.",
      );
      assert.notProperty(mt, "reasoning_effort");
      entries[2].model = "qwen-mt-flash";
      Zotero.Prefs.set("pdf2zh.llmApis", JSON.stringify(entries));
      await bridge.testKey("default", "qwen");
      assert.equal(requests[3].payload.model, "qwen-mt-flash");
      assert.equal(requests[3].payload.messages[0].content, "Hello.");
      const examples = [
        {
          id: 0,
          source: "基准测试",
          selection: [{ start: 0, quote: "基准测试" }],
          target: "benchmarks",
        },
      ];
      for (const [provider, model, effort] of [
        ["openai", "gpt-5.6-luna", "low"],
        ["gemini", "gemini-3.8-flash", "medium"],
        ["qwen", "qwen-plus", "default"],
      ]) {
        const answer = await bridge.alignHighlights(
          model,
          examples,
          effort,
          provider,
        );
        assert.deepEqual(answer.matches[0].quotes, ["benchmarks"]);
      }
      assert.equal(requests[4].payload.reasoning_effort, "low");
      assert.equal(requests[5].payload.reasoning_effort, "medium");
      assert.equal(requests[5].payload.response_format.type, "json_schema");
      assert.isFalse(requests[6].payload.enable_thinking);
      assert.equal(requests[6].payload.response_format.type, "json_object");
      assert.notProperty(requests[6].payload, "reasoning_effort");
      for (const base of [
        "https://dashscope.aliyuncs.com.evil.invalid/compatible-mode/v1",
        "http://dashscope.aliyuncs.com/compatible-mode/v1",
        "https://name:secret@dashscope.aliyuncs.com/compatible-mode/v1",
        "https://dashscope.aliyuncs.com/compatible-mode/v1?key=x",
      ])
        assert.throws(() => bridge.baseFor("qwen", base));
      assert.equal(
        bridge.baseFor(
          "qwen",
          "https://workspace123.cn-beijing.maas.aliyuncs.com/compatible-mode/v1",
        ),
        "https://workspace123.cn-beijing.maas.aliyuncs.com/compatible-mode/v1",
      );
      assert.throws(() => bridge.baseFor("gemini", entries[0].apiUrl));
      const beforeFailure = requests.length;
      main.fetch = async () => {
        throw Error("private failure details");
      };
      let error = "";
      try {
        await bridge.testKey("default", "gemini");
      } catch (e) {
        error = String(e);
      }
      assert.include(error, "gemini");
      assert.notInclude(error, "private failure");
      assert.equal(requests.length, beforeFailure);
    } finally {
      bridge.shutdown();
      main.fetch = originalFetch;
      if (originalEntries === undefined) Zotero.Prefs.clear("pdf2zh.llmApis");
      else Zotero.Prefs.set("pdf2zh.llmApis", originalEntries);
    }
  });
});
