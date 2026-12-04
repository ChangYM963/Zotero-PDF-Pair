import {
  fullTextReasoningEffort,
  reasoningChoices,
} from "../utils/reasoningSettings";

export type Provider = "openai" | "gemini" | "qwen";
export type TranslationService =
  | "siliconflowfree"
  | "openai"
  | "gemini"
  | "qwenmt";
export type Entry = {
  service: string;
  activate: boolean;
  apiKey: string;
  apiUrl: string;
  model: string;
  extraData?: Record<string, unknown>;
};
export const highlightProviderPref = "zotero-pdf-pair.highlightProvider";
export const highlightModelPref = "zotero-pdf-pair.highlightModel";
export const highlightAutoPref = "zotero-pdf-pair.highlightAPIAuto";
export const highlightEffortPref = "zotero-pdf-pair.highlightReasoningEffort";
export const providers = ["openai", "gemini", "qwen"] as const;
export const defaults = {
  openai: {
    name: "OpenAI",
    base: "https://api.openai.com/v1",
    model: "gpt-6.1-terra",
    highlight: "gpt-5.6-luna",
  },
  gemini: {
    name: "Gemini",
    base: "https://generativelanguage.googleapis.com/v1beta/openai",
    model: "gemini-3.8-flash",
    highlight: "gemini-3.8-flash",
  },
  qwen: {
    name: "Qwen",
    base: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    model: "qwen-mt-plus",
    highlight: "qwen-plus",
  },
};
declare const PDF2zhOfficial: {
  baseFor(provider: string, raw?: string): string;
};

export function providerFor(service: TranslationService): Provider {
  return service === "qwenmt"
    ? "qwen"
    : service === "gemini"
      ? "gemini"
      : "openai";
}
export function readEntries(): Entry[] {
  try {
    const entries = JSON.parse(
      String(Zotero.Prefs.get("pdf2zh.llmApis") || "[]"),
    );
    if (Array.isArray(entries)) return entries;
  } catch {
    /* Credential parse errors must not include the stored text. */
  }
  throw Error("无法读取翻译配置，请检查插件设置。");
}
export function account(provider: Provider): Entry | undefined {
  const service = provider === "qwen" ? "qwenmt" : provider;
  return readEntries().find(
    (e) =>
      e.activate &&
      (e.service === service ||
        (service === "qwenmt" && e.service === "qwen-mt")),
  );
}
export function translationService(): TranslationService {
  const value = String(
    Zotero.Prefs.get("pdf2zh.next_service") || "siliconflowfree",
  );
  if (["siliconflowfree", "openai", "gemini", "qwenmt"].includes(value))
    return value as TranslationService;
  if (value === "qwen-mt") return "qwenmt";
  throw Error("请在插件设置中选择全文翻译服务。");
}
export function defaultHighlightEffort(model: string) {
  return ["gpt-5.6-luna", "gpt-6.1-terra"].includes(model) ? "low" : "default";
}
export function effortChoices(
  provider: Provider,
  model: string,
  fullText = false,
) {
  if (provider === "qwen")
    return fullText
      ? [["default", "翻译专用模型"]]
      : [["default", "非思考模式（用于短语匹配）"]];
  if (provider === "gemini")
    return reasoningChoices.filter(
      ([value]) =>
        ["default", "minimal", "low", "medium", "high"].includes(value) ||
        (value === "none" && model.startsWith("gemini-2.5")),
    );
  return reasoningChoices;
}
export function validateChoice(
  provider: Provider,
  model: string,
  effort: string,
  fullText = false,
) {
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,149}$/.test(model))
    throw Error("模型名称无效。");
  if (
    provider === "qwen" &&
    fullText &&
    !["qwen-mt-plus", "qwen-mt-flash"].includes(model)
  )
    throw Error("Qwen 全文翻译请选择 MT Plus 或 MT Flash。");
  if (
    provider === "qwen" &&
    !fullText &&
    !/^qwen-(plus|flash)(?:-latest|-\d{4}-\d{2}-\d{2})?$/.test(model)
  )
    throw Error(
      "高亮补配请选择 qwen-plus 或 qwen-flash（也可填写其快照版本）。",
    );
  if (
    !effortChoices(provider, model, fullText).some(
      ([value]) => value === effort,
    )
  )
    throw Error("该服务不支持所选推理强度，请重新选择。");
}
export function parseTerms(raw: string) {
  const seen = new Set<string>();
  return raw
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .map((line) => {
      const at = line.indexOf("=");
      const source = line.slice(0, at).trim(),
        target = line.slice(at + 1).trim();
      if (at < 1 || !source || !target || seen.has(source))
        throw Error("术语表请每行填写“原文 = 译文”，原文不可重复。");
      seen.add(source);
      return { source, target };
    });
}
export function highlightSettings() {
  const provider = String(
    Zotero.Prefs.get(highlightProviderPref) || "openai",
  ) as Provider;
  if (!providers.includes(provider)) throw Error("请选择高亮补配服务。");
  const model = String(
    Zotero.Prefs.get(highlightModelPref) || defaults[provider].highlight,
  );
  return {
    provider,
    model,
    effort: String(
      Zotero.Prefs.get(highlightEffortPref) || defaultHighlightEffort(model),
    ),
    auto: Zotero.Prefs.get(highlightAutoPref) === true,
  };
}
export type AccountDraft = {
  model: string;
  effort: string;
  key: string;
  base: string;
  domains: string;
  terms: string;
  hasKey: boolean;
};
export type Configuration = {
  service: TranslationService;
  accounts: Record<Provider, AccountDraft>;
  highlight: ReturnType<typeof highlightSettings>;
};
export function configuration(): Configuration {
  const accounts = {} as Record<Provider, AccountDraft>;
  for (const provider of providers) {
    const saved = account(provider);
    accounts[provider] = {
      model: saved?.model || defaults[provider].model,
      effort:
        provider === "qwen"
          ? "default"
          : fullTextReasoningEffort(saved?.extraData),
      base: saved?.apiUrl || defaults[provider].base,
      hasKey: !!saved?.apiKey,
      key: "",
      domains: String(saved?.extraData?.ali_domains || ""),
      terms: String(saved?.extraData?.pair_qwen_terms || ""),
    };
  }
  return {
    service: translationService(),
    accounts,
    highlight: highlightSettings(),
  };
}
export function saveConfiguration(config: Configuration) {
  if (
    !["siliconflowfree", "openai", "gemini", "qwenmt"].includes(config.service)
  )
    throw Error("请选择全文翻译服务。");
  if (!providers.includes(config.highlight.provider))
    throw Error("请选择高亮补配服务。");
  const list = readEntries();
  for (const provider of providers) {
    const draft = config.accounts[provider];
    const service = provider === "qwen" ? "qwenmt" : provider;
    const old = list.find(
      (e) =>
        e.activate &&
        (e.service === service ||
          (service === "qwenmt" && e.service === "qwen-mt")),
    );
    const model = draft.model.trim();
    validateChoice(provider, model, draft.effort, true);
    const base = PDF2zhOfficial.baseFor(provider, draft.base);
    if (provider === "qwen") parseTerms(draft.terms);
    const key = draft.key.trim() || old?.apiKey || "";
    const needsKey =
      (config.service !== "siliconflowfree" &&
        providerFor(config.service) === provider) ||
      (config.highlight.auto && config.highlight.provider === provider);
    if (needsKey && !key)
      throw Error("请填写 " + defaults[provider].name + " API Key。");
    list
      .filter(
        (e) =>
          e.service === service ||
          (service === "qwenmt" && e.service === "qwen-mt"),
      )
      .forEach((e) => {
        e.activate = false;
      });
    const entry = old || {
      service,
      activate: true,
      model,
      apiUrl: base,
      apiKey: key,
    };
    Object.assign(entry, {
      service,
      activate: true,
      model,
      apiUrl: base,
      apiKey: key,
      extraData: {
        ...old?.extraData,
        ...(provider === "qwen"
          ? {
              ali_domains: draft.domains.trim(),
              pair_qwen_terms: draft.terms.trim(),
            }
          : {
              openai_send_reasoning_effort: draft.effort !== "default",
              openai_reasoning_effort:
                draft.effort === "default" ? "medium" : draft.effort,
            }),
      },
    });
    if (!old) list.push(entry);
  }
  const h = config.highlight;
  validateChoice(h.provider, h.model.trim(), h.effort);
  // All validation precedes persistent writes, including the credential store.
  Zotero.Prefs.set("pdf2zh.llmApis", JSON.stringify(list));
  Zotero.Prefs.set("pdf2zh.next_service", config.service);
  Zotero.Prefs.set("pdf2zh.next_serviceSelect", config.service);
  Zotero.Prefs.set(highlightProviderPref, h.provider);
  Zotero.Prefs.set(highlightModelPref, h.model.trim());
  Zotero.Prefs.set(highlightEffortPref, h.effort);
  Zotero.Prefs.set(highlightAutoPref, h.auto);
}
