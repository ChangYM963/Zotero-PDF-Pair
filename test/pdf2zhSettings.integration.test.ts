import { assert } from "chai";

describe("integrated PDF2zh settings pane", function () {
  this.timeout(40000);

  it("opens the real pane, saves and reuses an API key, and tests only on click", async function () {
    assert.include(
      String(Zotero.DataDirectory.dir).replaceAll("\\", "/"),
      "/.scaffold/test/data",
    );
    const main = Zotero.getMainWindow() as any;
    const fetch = main.fetch;
    let calls = 0,
      prefs: any;
    let expectedEffort: string | undefined;
    let expectedProvider = "openai";
    let lastPayload: any;
    const wait = async (condition: () => boolean, stage: string) => {
      for (let i = 0; i < 100; i++) {
        if (condition()) return;
        await Zotero.Promise.delay(100);
      }
      throw Error("Settings UI was not ready: " + stage);
    };
    try {
      main.fetch = async (url: string, opts: any) => {
        const endpoints: Record<string, string> = {
          openai: "https://api.openai.com/v1/chat/completions",
          gemini:
            "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
          qwen: "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions",
        };
        const secrets: Record<string, string> = {
          openai: "fake-settings-only",
          gemini: "fake-gemini-settings",
          qwen: "fake-qwen-settings",
        };
        assert.equal(url, endpoints[expectedProvider]);
        assert.equal(
          opts.headers.Authorization,
          "Bearer " + secrets[expectedProvider],
        );
        const payload = JSON.parse(opts.body);
        lastPayload = payload;
        assert.equal(payload.reasoning_effort, expectedEffort);
        if (expectedEffort === "high")
          assert.isAtLeast(payload.max_completion_tokens, 8192);
        calls++;
        return new main.Response(
          JSON.stringify({ choices: [{ message: { content: "你好。" } }] }),
        );
      };
      (Zotero as any).ZoteroPDFPair.api.pdf2zh.configure();
      await wait(
        () =>
          !!(prefs =
            Services.wm.getMostRecentWindow(
              "zotero:pref",
            ))?.document?.querySelector("#pair-api-settings[data-bound]"),
        "initial pane",
      );
      const get = (suffix: string) =>
        prefs.document.querySelector("#pair-api-" + suffix);
      const provider = get("provider"),
        model = get("model"),
        key = get("key"),
        test = get("test");
      assert.equal(provider.value, "siliconflowfree");
      const alignModel = prefs.document.getElementById("pair-align-model"),
        auto = prefs.document.getElementById("pair-align-auto");
      const effort = get("effort"),
        alignEffort = prefs.document.getElementById("pair-align-effort");
      assert.equal(effort.value, "default");
      assert.equal(alignEffort.value, "low");
      assert.isNull(
        prefs.document.querySelector('[data-l10n-id="pref-section-about"]'),
      );
      assert.equal(
        prefs.document
          .querySelector("#pair-project-contact")
          ?.getAttribute("href"),
        "https://changym963.github.io/",
      );
      assert.notInclude(
        prefs.document.querySelector("#pair-api-settings").parentElement
          .textContent,
        "Star it on GitHub",
      );
      assert.equal(alignModel.value, "gpt-5.6-luna");
      assert.isFalse(auto.checked);
      assert.equal(get("base").value, "https://api.openai.com/v1");
      assert.isTrue(get("base").readOnly);
      provider.value = "openai";
      provider.dispatchEvent(new prefs.Event("change"));
      assert.isFalse(key.disabled);
      get("save").click();
      assert.include(get("status").textContent, "Key");
      key.value = "fake-settings-only";
      key.dispatchEvent(new prefs.Event("input"));
      get("save").click();
      assert.equal(key.value, "");
      assert.isFalse(test.disabled);
      model.value = "gpt-6.1-terra";
      effort.value = "high";
      effort.dispatchEvent(new prefs.Event("change"));
      assert.isTrue(
        test.disabled,
        "unsaved effort cannot be tested with an old setting",
      );
      alignEffort.value = "medium";
      alignEffort.dispatchEvent(new prefs.Event("change"));
      get("save").click();
      const api = (Zotero as any).ZoteroPDFPair.api.pdf2zh;
      assert.equal(api.settingsForDisplay().effort, "high");
      assert.equal(
        Zotero.Prefs.get("zotero-pdf-pair.highlightReasoningEffort"),
        "medium",
      );
      expectedEffort = "high";
      assert.equal(calls, 0);
      test.click();
      await wait(
        () => get("status").textContent.includes("你好。"),
        "high effort response",
      );
      assert.equal(calls, 1);
      prefs.close();
      await wait(
        () =>
          prefs.closed &&
          Services.wm.getMostRecentWindow("zotero:pref") !== prefs,
        "old pane closed",
      );
      api.configure();
      await wait(() => {
        const next = Services.wm.getMostRecentWindow("zotero:pref") as any;
        if (
          next?.document.querySelector("#pair-api-settings[data-bound]") &&
          next !== prefs
        ) {
          prefs = next;
          return true;
        }
        return false;
      }, "reopened pane");
      assert.equal(get("effort").value, "high");
      assert.equal(
        prefs.document.getElementById("pair-align-effort").value,
        "medium",
      );
      get("effort").value = "default";
      get("effort").dispatchEvent(new prefs.Event("change"));
      get("save").click();
      const savedEntries = JSON.parse(
        String(Zotero.Prefs.get("pdf2zh.llmApis")),
      );
      assert.isFalse(savedEntries[0].extraData.openai_send_reasoning_effort);
      expectedEffort = undefined;
      get("test").click();
      await wait(
        () => get("status").textContent.includes("你好。"),
        "default effort response",
      );
      assert.equal(calls, 2);
      // Use the newly opened controls after checking persistence.
      const currentProvider = get("provider");
      currentProvider.value = "siliconflowfree";
      currentProvider.dispatchEvent(new prefs.Event("change"));
      const currentAuto = prefs.document.getElementById("pair-align-auto");
      currentAuto.checked = true;
      currentAuto.dispatchEvent(new prefs.Event("change"));
      get("save").click();
      assert.isTrue(get("test").disabled);
      assert.isTrue(get("effort").disabled);
      assert.equal(Zotero.Prefs.get("zotero-pdf-pair.highlightAPIAuto"), true);
      assert.equal(
        Zotero.Prefs.get("zotero-pdf-pair.highlightModel"),
        "gpt-5.6-luna",
      );
      assert.equal(
        calls,
        2,
        "enabling optional fallback does not call the model",
      );
      assert.equal(Zotero.Prefs.get("pdf2zh.next_service"), "siliconflowfree");
      const field = (id: string) => prefs.document.getElementById(id);
      field("pair-gemini-key").value = "fake-gemini-settings";
      field("pair-qwen-key").value = "fake-qwen-settings";
      get("provider").value = "qwenmt";
      get("provider").dispatchEvent(new prefs.Event("change"));
      assert.isTrue(get("model").hidden);
      assert.isFalse(get("mt-model").hidden);
      assert.deepEqual(
        Array.from(get("mt-model").options, (o: any) => o.value),
        ["qwen-mt-plus", "qwen-mt-flash"],
      );
      get("mt-model").value = "qwen-mt-flash";
      assert.isTrue(get("effort").disabled);
      field("pair-align-provider").value = "gemini";
      field("pair-align-provider").dispatchEvent(new prefs.Event("change"));
      assert.equal(field("pair-align-model").value, "gemini-3.8-flash");
      field("pair-qwen-domains").value = "Academic machine learning papers.";
      field("pair-qwen-terms").value = "benchmark = 基准测试";
      field("pair-keys-show").checked = true;
      field("pair-keys-show").dispatchEvent(new prefs.Event("change"));
      assert.equal(field("pair-qwen-key").type, "text");
      const oldStore = Zotero.Prefs.get("pdf2zh.llmApis");
      field("pair-qwen-base").value =
        "https://invalid.example/compatible-mode/v1";
      get("save").click();
      assert.include(get("status").textContent, "官方");
      assert.equal(
        Zotero.Prefs.get("pdf2zh.llmApis"),
        oldStore,
        "invalid endpoint never partially saves credentials",
      );
      field("pair-qwen-base").value =
        "https://dashscope.aliyuncs.com/compatible-mode/v1";
      get("save").click();
      assert.equal(field("pair-qwen-key").value, "");
      assert.equal(field("pair-qwen-key").type, "password");
      assert.equal(api.configuration().highlight.provider, "gemini");
      expectedProvider = "qwen";
      get("test").click();
      await wait(
        () => get("status").textContent.includes("你好。"),
        "Qwen MT response",
      );
      assert.equal(lastPayload.model, "qwen-mt-flash");
      assert.equal(lastPayload.messages[0].content, "Hello.");
      assert.equal(lastPayload.translation_options.terms[0].target, "基准测试");
      get("provider").value = "gemini";
      get("provider").dispatchEvent(new prefs.Event("change"));
      field("pair-align-provider").value = "qwen";
      field("pair-align-provider").dispatchEvent(new prefs.Event("change"));
      assert.equal(field("pair-align-model").value, "qwen-plus");
      assert.equal(get("model").value, "gemini-3.8-flash");
      get("save").click();
      expectedProvider = "gemini";
      get("test").click();
      await wait(
        () => get("status").textContent.includes("你好。"),
        "Gemini response",
      );
      assert.equal(lastPayload.model, "gemini-3.8-flash");
      expectedProvider = "qwen";
      field("pair-align-test").click();
      await wait(
        () => get("status").textContent.includes("qwen-plus"),
        "Qwen highlight model response",
      );
      assert.isFalse(lastPayload.enable_thinking);
      assert.equal(api.configuration().accounts.qwen.model, "qwen-mt-flash");
      assert.equal(api.configuration().highlight.model, "qwen-plus");
    } finally {
      main.fetch = fetch;
      Zotero.Prefs.clear("zotero-pdf-pair.highlightAPIAuto");
      Zotero.Prefs.clear("zotero-pdf-pair.highlightModel");
      Zotero.Prefs.clear("zotero-pdf-pair.highlightReasoningEffort");
      Zotero.Prefs.clear("zotero-pdf-pair.highlightProvider");
      prefs?.close();
      for (const name of ["next_service", "next_serviceSelect", "llmApis"])
        Zotero.Prefs.clear("pdf2zh." + name);
    }
  });
});
