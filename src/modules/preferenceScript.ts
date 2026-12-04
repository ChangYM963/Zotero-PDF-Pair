import { config } from "../../package.json";
import { SplitViewFactory } from "./splitView";
import { PDF2zhTranslation } from "./pdf2zh";
import {
  defaults,
  providers,
  providerFor,
  effortChoices,
  defaultHighlightEffort,
  type Provider,
  type Configuration,
} from "./llmSettings";
import { getPref, setPref } from "../utils/prefs";
import type { SplitTabsTitleMode } from "../utils/splitTabTitle";

function isSplitTabsTitleMode(value: string): value is SplitTabsTitleMode {
  return (
    value === "titleCreatorYear" ||
    value === "creatorYearTitle" ||
    value === "attachmentTitle" ||
    value === "filename"
  );
}

function syncSplitTabsTitleMenulist(doc: Document, mode: SplitTabsTitleMode) {
  const menulist = doc.querySelector(
    `#zotero-prefpane-${config.addonRef}-split-tabs-title`,
  ) as
    | (Element & {
        value: string;
        selectedItem?: Element | null;
        setAttribute(name: string, value: string): void;
      })
    | null;
  if (!menulist) return;

  menulist.value = mode;
  const selectedItem = doc.querySelector(
    `#zotero-prefpane-${config.addonRef}-split-tabs-title menuitem[value="${mode}"]`,
  ) as Element | null;
  if (selectedItem) {
    menulist.selectedItem = selectedItem;
    const label = selectedItem.getAttribute("label");
    if (label) {
      menulist.setAttribute("label", label);
    }
  }
}

export async function registerPrefsScripts(_window: Window) {
  // This function is called when the prefs window is opened
  // See addon/content/preferences.xhtml onpaneload
  if (!addon.data.prefs) {
    addon.data.prefs = {
      window: _window,
    };
  } else {
    addon.data.prefs.window = _window;
  }
  updatePrefsUI();
  bindPrefEvents();
  bindTranslationSettings(_window.document);
}

function bindTranslationSettings(doc: Document) {
  const panel = doc.querySelector<HTMLElement>("#pair-api-settings");
  if (!panel || panel.dataset.bound) return;
  const input = (id: string) => doc.getElementById(id) as HTMLInputElement;
  const select = (id: string) => doc.getElementById(id) as HTMLSelectElement;
  const button = (id: string) => doc.getElementById(id) as HTMLButtonElement;
  const provider = select("pair-api-provider"),
    model = input("pair-api-model");
  const mtModel = select("pair-api-mt-model"),
    effort = select("pair-api-effort");
  const alignProvider = select("pair-align-provider"),
    alignModel = input("pair-align-model");
  const alignEffort = select("pair-align-effort"),
    auto = input("pair-align-auto");
  const status = doc.getElementById("pair-api-status")!;
  const save = button("pair-api-save"),
    test = button("pair-api-test"),
    alignTest = button("pair-align-test");
  const keys = {
    openai: input("pair-api-key"),
    gemini: input("pair-gemini-key"),
    qwen: input("pair-qwen-key"),
  };
  let draft: Configuration;
  try {
    draft = PDF2zhTranslation.configuration();
  } catch (e) {
    status.textContent = (e as Error).message;
    save.disabled = test.disabled = alignTest.disabled = true;
    return;
  }
  let fullService = draft.service,
    selectedAlign = draft.highlight.provider;
  const highlightDrafts = Object.fromEntries(
    providers.map((p) => [
      p,
      {
        model: defaults[p].highlight,
        effort: defaultHighlightEffort(defaults[p].highlight),
      },
    ]),
  ) as Record<Provider, { model: string; effort: string }>;
  highlightDrafts[selectedAlign] = { ...draft.highlight };
  let dirty = false,
    testing = false;
  function fillEfforts(
    target: HTMLSelectElement,
    p: Provider,
    name: string,
    value: string,
    full = false,
  ) {
    target.replaceChildren();
    for (const [optionValue, label] of effortChoices(p, name, full)) {
      const option = doc.createElementNS(
        "http://www.w3.org/1999/xhtml",
        "option",
      );
      option.setAttribute("value", optionValue);
      option.textContent = label;
      target.append(option);
    }
    target.value = value;
    if (!target.value) target.value = "default";
    target.disabled =
      p === "qwen" || (full && fullService === "siliconflowfree");
  }
  function renderFull() {
    const p = providerFor(fullService),
      data = draft.accounts[p];
    provider.value = fullService;
    model.value = data.model;
    mtModel.value = p === "qwen" ? data.model : "qwen-mt-plus";
    model.hidden = fullService === "qwenmt";
    mtModel.hidden = fullService !== "qwenmt";
    model.disabled = fullService === "siliconflowfree";
    doc
      .getElementById("pair-api-model-label")!
      .setAttribute(
        "for",
        fullService === "qwenmt" ? "pair-api-mt-model" : "pair-api-model",
      );
    (doc.getElementById("pair-qwen-options") as HTMLElement).hidden =
      fullService !== "qwenmt";
    fillEfforts(effort, p, data.model, data.effort, true);
  }
  function renderAlign() {
    const data = highlightDrafts[selectedAlign];
    alignProvider.value = selectedAlign;
    alignModel.value = data.model;
    fillEfforts(alignEffort, selectedAlign, data.model, data.effort);
    const suggestions = doc.getElementById("pair-align-suggestions")!;
    suggestions.replaceChildren();
    const names =
      selectedAlign === "qwen"
        ? ["qwen-plus", "qwen-flash"]
        : [defaults[selectedAlign].highlight];
    for (const value of names) {
      const option = doc.createElementNS(
        "http://www.w3.org/1999/xhtml",
        "option",
      );
      option.setAttribute("value", value);
      suggestions.append(option);
    }
  }
  function refreshTests() {
    test.disabled =
      testing ||
      dirty ||
      fullService === "siliconflowfree" ||
      !draft.accounts[providerFor(fullService)].hasKey;
    alignTest.disabled =
      testing || dirty || !draft.accounts[selectedAlign].hasKey;
  }
  function changed() {
    dirty = true;
    status.textContent = "修改后请点击“保存翻译设置”。";
    refreshTests();
  }
  function stashFull() {
    const data = draft.accounts[providerFor(fullService)];
    data.model = fullService === "qwenmt" ? mtModel.value : model.value.trim();
    data.effort = effort.value;
  }
  function stashAlign() {
    highlightDrafts[selectedAlign] = {
      model: alignModel.value.trim(),
      effort: alignEffort.value,
    };
  }
  function renderKeys() {
    for (const p of providers) {
      keys[p].value = "";
      keys[p].type = "password";
      keys[p].placeholder = draft.accounts[p].hasKey
        ? "已保存，留空沿用原 Key"
        : "输入自己的 " + defaults[p].name + " API Key";
    }
    input("pair-keys-show").checked = false;
    input("pair-qwen-base").value = draft.accounts.qwen.base;
    (doc.getElementById("pair-qwen-domains") as HTMLTextAreaElement).value =
      draft.accounts.qwen.domains;
    (doc.getElementById("pair-qwen-terms") as HTMLTextAreaElement).value =
      draft.accounts.qwen.terms;
  }
  auto.checked = draft.highlight.auto;
  renderFull();
  renderAlign();
  renderKeys();
  refreshTests();
  panel.dataset.bound = "true";
  provider.addEventListener("change", () => {
    stashFull();
    fullService = provider.value as Configuration["service"];
    renderFull();
    changed();
  });
  alignProvider.addEventListener("change", () => {
    stashAlign();
    selectedAlign = alignProvider.value as Provider;
    renderAlign();
    changed();
  });
  model.addEventListener("input", () => {
    fillEfforts(
      effort,
      providerFor(fullService),
      model.value.trim(),
      effort.value,
      true,
    );
    changed();
  });
  alignModel.addEventListener("input", () => {
    fillEfforts(
      alignEffort,
      selectedAlign,
      alignModel.value.trim(),
      alignEffort.value,
    );
    changed();
  });
  for (const element of [mtModel, effort, alignEffort, auto])
    element.addEventListener("change", changed);
  for (const element of [
    ...Object.values(keys),
    input("pair-qwen-base"),
    doc.getElementById("pair-qwen-domains")!,
    doc.getElementById("pair-qwen-terms")!,
  ])
    element.addEventListener("input", changed);
  input("pair-keys-show").addEventListener("change", () => {
    for (const key of Object.values(keys))
      key.type = input("pair-keys-show").checked ? "text" : "password";
  });
  save.addEventListener("click", () => {
    try {
      stashFull();
      stashAlign();
      draft.service = fullService;
      draft.highlight = {
        provider: selectedAlign,
        ...highlightDrafts[selectedAlign],
        auto: auto.checked,
      };
      for (const p of providers) draft.accounts[p].key = keys[p].value;
      draft.accounts.qwen.base = input("pair-qwen-base").value.trim();
      draft.accounts.qwen.domains = (
        doc.getElementById("pair-qwen-domains") as HTMLTextAreaElement
      ).value;
      draft.accounts.qwen.terms = (
        doc.getElementById("pair-qwen-terms") as HTMLTextAreaElement
      ).value;
      PDF2zhTranslation.saveConfiguration(draft);
      draft = PDF2zhTranslation.configuration();
      dirty = false;
      renderKeys();
      renderFull();
      renderAlign();
      refreshTests();
      status.textContent = "翻译设置已保存。";
    } catch (e) {
      status.textContent = (e as Error).message;
    }
  });
  for (const [control, kind] of [
    [test, "translation"],
    [alignTest, "highlight"],
  ] as const) {
    control.addEventListener("click", async () => {
      if (control.disabled) return;
      testing = true;
      refreshTests();
      status.textContent = "正在测试所选模型…";
      try {
        status.textContent = await PDF2zhTranslation.testSavedProvider(kind);
      } catch (e) {
        status.textContent = (e as Error).message;
      } finally {
        testing = false;
        refreshTests();
      }
    });
  }
}

function updatePrefsUI() {
  if (!addon.data.prefs?.window) return;
  const doc = addon.data.prefs.window.document;

  const mode = getPref("splitTabsTitle");
  syncSplitTabsTitleMenulist(
    doc,
    isSplitTabsTitleMode(mode) ? mode : "filename",
  );

  // Initialize color preview with current pref values
  updateColorPreview(doc);
}

function bindPrefEvents() {
  if (!addon.data.prefs?.window) return;
  const doc = addon.data.prefs.window.document;

  // Checkbox: Follow mouse focus to switch primary window
  const followFocusCheckbox = doc.querySelector(
    `#zotero-prefpane-${config.addonRef}-follow-focus`,
  ) as HTMLInputElement | null;
  followFocusCheckbox?.addEventListener("command", (e: Event) => {
    const target = e.target as HTMLInputElement;
    setPref("followFocusPrimary", target.checked);
  });

  const splitTabsTitleMenulist = doc.querySelector(
    `#zotero-prefpane-${config.addonRef}-split-tabs-title`,
  ) as (Element & { value: SplitTabsTitleMode }) | null;
  splitTabsTitleMenulist?.addEventListener("command", (e: Event) => {
    const target = e.target as Element & { value: string };
    const mode = isSplitTabsTitleMode(target.value) ? target.value : "filename";
    setPref("splitTabsTitle", mode);
    syncSplitTabsTitleMenulist(doc, mode);
    SplitViewFactory.refreshOpenSplitViewTabTitles();
  });

  // RGB inputs: Primary scrollbar color
  const rInput = doc.querySelector(
    `#zotero-prefpane-${config.addonRef}-scrollbar-r`,
  ) as HTMLInputElement | null;
  const gInput = doc.querySelector(
    `#zotero-prefpane-${config.addonRef}-scrollbar-g`,
  ) as HTMLInputElement | null;
  const bInput = doc.querySelector(
    `#zotero-prefpane-${config.addonRef}-scrollbar-b`,
  ) as HTMLInputElement | null;

  const handleColorChange = (
    input: HTMLInputElement | null,
    prefKey: "primaryScrollbarR" | "primaryScrollbarG" | "primaryScrollbarB",
  ) => {
    if (!input) return;
    input.addEventListener("change", () => {
      let val = parseInt(input.value, 10);
      if (isNaN(val)) val = 0;
      // Clamp to 0-255
      val = Math.max(0, Math.min(255, val));
      input.value = String(val);
      setPref(prefKey, val);
      updateColorPreview(doc);
    });
  };

  handleColorChange(rInput, "primaryScrollbarR");
  handleColorChange(gInput, "primaryScrollbarG");
  handleColorChange(bInput, "primaryScrollbarB");
}

function updateColorPreview(doc: Document) {
  const r = getPref("primaryScrollbarR") ?? 255;
  const g = getPref("primaryScrollbarG") ?? 0;
  const b = getPref("primaryScrollbarB") ?? 0;

  const preview = doc.querySelector(
    `#zotero-prefpane-${config.addonRef}-color-preview`,
  ) as HTMLElement | null;
  if (preview) {
    preview.style.backgroundColor = `rgb(${r}, ${g}, ${b})`;
  }
}
