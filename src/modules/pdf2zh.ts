import { config } from "../../package.json";
import { SplitViewFactory } from "./splitView";
import { batchSources } from "./batchSources";
import {
  account,
  configuration,
  providerFor,
  saveConfiguration,
  translationService,
  validateChoice,
  type Configuration,
  type Entry,
} from "./llmSettings";

declare const PDF2zhOnDemand: {
  batch<T>(url: string, work: () => Promise<T>): Promise<T>;
};
declare const PDF2zhOfficial: {
  withService<T>(
    service: string,
    entry: Entry | undefined,
    url: string,
    fn: (safe: Entry | undefined) => Promise<T>,
  ): Promise<T>;
  testKey(effort: string, provider?: string, model?: string): Promise<string>;
  shutdown(): void;
};
const label = "PDF2zh · 生成或打开中文对照";
const win = () => Zotero.getMainWindow() as any;
const get = (name: string) => Zotero.Prefs.get("pdf2zh." + name);
const say = (message: string) =>
  Services.prompt.alert(win(), "PDF2zh 中文对照", message);
const err = (e: unknown) => (e instanceof Error ? e.message : String(e));
export class PDF2zhTranslation {
  private static alive = false;
  private static active = new Set<number>();
  private static batchRunning = false;
  private static stopBatch = false;
  private static menu = (e: any) => {
    if (e.reader?.itemID)
      e.append({ label, onCommand: () => this.launch(e.reader.itemID) });
  };
  static register() {
    this.alive = true;
    Zotero.Reader.registerEventListener(
      "createViewContextMenu",
      this.menu,
      config.addonID,
    );
    ztoolkit.Menu.register("item", {
      tag: "menuitem",
      id: config.addonRef + "-pdf2zh",
      label,
      commandListener: () => this.launch(),
    });
    ztoolkit.Menu.register("item", {
      tag: "menuitem",
      id: config.addonRef + "-pdf2zh-batch",
      label: "PDF2zh · 批量翻译所选论文",
      commandListener: () =>
        void this.batch(win().ZoteroPane.getSelectedItems()).catch((e) =>
          say(err(e)),
        ),
    });
    ztoolkit.Menu.register("menuTools", {
      tag: "menuitem",
      id: config.addonRef + "-pdf2zh-stop-batch",
      label: "PDF2zh · 停止剩余批量翻译",
      commandListener: () => {
        if (this.batchRunning) {
          this.stopBatch = true;
          say("当前论文完成后停止处理其余论文。");
        } else say("当前没有批量翻译任务。");
      },
    });
    ztoolkit.Menu.register("menuTools", {
      tag: "menuitem",
      id: config.addonRef + "-pdf2zh-settings",
      label: "PDF2zh 中文对照设置…",
      commandListener: () => {
        try {
          this.configure();
        } catch (e) {
          say(err(e));
        }
      },
    });
    ztoolkit.Menu.register("menuTools", {
      tag: "menuitem",
      id: config.addonRef + "-pdf2zh-test",
      label: "测试全文翻译模型（发送一句英文）",
      commandListener: () => {
        void this.testSavedProvider("translation").then(say, (e) =>
          say(err(e)),
        );
      },
    });
  }
  static stop() {
    this.alive = false;
    Zotero.Reader.unregisterEventListener("createViewContextMenu", this.menu);
    PDF2zhOfficial.shutdown();
  }
  static configure() {
    Zotero.Utilities.Internal.openPreferences(config.addonRef + "-settings");
  }
  static configuration() {
    return configuration();
  }
  static saveConfiguration(settings: Configuration) {
    saveConfiguration(settings);
  }
  static settingsForDisplay() {
    const saved = configuration();
    const selected = saved.accounts[providerFor(saved.service)];
    return {
      provider: saved.service,
      model: selected.model,
      hasKey: selected.hasKey,
      effort: selected.effort,
    };
  }
  static testSavedOpenAI() {
    const selected = configuration().accounts.openai;
    return PDF2zhOfficial.testKey(selected.effort, "openai", selected.model);
  }
  static testSavedProvider(kind: "translation" | "highlight") {
    const saved = configuration();
    if (kind === "translation" && saved.service === "siliconflowfree")
      throw Error("请选择需要测试的 API 服务。");
    const provider =
      kind === "highlight"
        ? saved.highlight.provider
        : providerFor(saved.service);
    const selected =
      kind === "highlight" ? saved.highlight : saved.accounts[provider];
    validateChoice(
      provider,
      selected.model,
      selected.effort,
      kind === "translation",
    );
    return PDF2zhOfficial.testKey(selected.effort, provider, selected.model);
  }
  static saveSettings(
    selected: string,
    modelName: string,
    newKey: string,
    effort?: string,
  ) {
    const saved = configuration();
    if (!["siliconflowfree", "openai", "gemini", "qwenmt"].includes(selected))
      throw Error("请选择翻译服务。");
    saved.service = selected as Configuration["service"];
    const provider = providerFor(saved.service);
    const draft = saved.accounts[provider];
    draft.model = modelName.trim();
    draft.key = newKey;
    if (effort !== undefined) draft.effort = effort;
    saveConfiguration(saved);
  }
  private static launch(id?: number) {
    if (!id && win().ZoteroPane.getSelectedItems().length > 1) {
      void this.batch(win().ZoteroPane.getSelectedItems()).catch((e) =>
        say(err(e)),
      );
      return;
    }
    if (this.batchRunning) {
      say("正在批量翻译，请等待当前队列结束。");
      return;
    }
    const selected = id || win().ZoteroPane.getSelectedItems()[0]?.id;
    if (!selected) {
      say("请先打开或选中原文 PDF 附件。");
      return;
    }
    if (this.active.has(selected)) return;
    if (this.active.size) {
      say("请等当前 PDF2zh 任务完成后再翻译下一篇。");
      return;
    }
    this.active.add(selected);
    void this.run(selected)
      .catch((e) => {
        if (this.alive) say(err(e));
      })
      .finally(() => this.active.delete(selected));
  }
  static async batch(items: Zotero.Item[]) {
    if (this.batchRunning || this.active.size)
      throw Error("已有翻译任务正在处理。");
    if (!items.length) throw Error("请在文库中选中论文条目或原文 PDF。");
    this.batchRunning = true;
    this.stopBatch = false;
    const report = {
      created: 0,
      reused: 0,
      skipped: 0,
      failed: 0,
      remaining: 0,
    };
    const progress = new Zotero.ProgressWindow();
    try {
      const queue = await batchSources(items);
      progress.changeHeadline("PDF2zh 批量翻译");
      progress.show();
      const line = new progress.ItemProgress(
        "",
        "准备处理 " + queue.length + " 项",
      );
      for (const [index, entry] of queue.entries()) {
        if (!this.alive || this.stopBatch) {
          report.remaining = queue.length - index;
          break;
        }
        line.setText(index + 1 + "/" + queue.length + " · " + entry.label);
        if (!entry.source) {
          report.skipped++;
          new progress.ItemProgress("", entry.label + " · " + entry.reason);
          continue;
        }
        try {
          const result = await this.run(entry.source.id, false);
          report[result]++;
        } catch (e) {
          report.failed++;
          new progress.ItemProgress("", entry.label + " · " + err(e));
        }
        line.setProgress(Math.round((100 * (index + 1)) / queue.length));
      }
      line.setText(
        "新译 " +
          report.created +
          " 篇，复用 " +
          report.reused +
          " 篇，跳过 " +
          report.skipped +
          " 项，失败 " +
          report.failed +
          " 项，未处理 " +
          report.remaining +
          " 项",
      );
      return report;
    } finally {
      this.batchRunning = false;
      progress.startCloseTimer(report.failed || report.skipped ? 30000 : 8000);
    }
  }
  static async run(
    id: number,
    openAfter = true,
  ): Promise<"created" | "reused"> {
    const source = await Zotero.Items.getAsync(id);
    if (!source?.isPDFAttachment() || source.deleted || !source.parentID)
      throw Error("请在论文条目下的原文 PDF 附件上使用此命令。");
    const parent = await Zotero.Items.getAsync(source.parentID);
    const path = await source.getFilePathAsync();
    if (!path || !(await IOUtils.exists(path)))
      throw Error("请先下载原文 PDF 到本机。");
    const hash = await IOUtils.computeHexDigest(path, "sha256");
    const marker = "urn:zotero-pdf-pair:pdf2zh:" + source.key + ":" + hash;
    const filename = "ch-pdf2zh-" + source.key + "-" + hash.slice(0, 16);
    const children = Zotero.Items.get(parent.getAttachments()) as Zotero.Item[];
    if (
      String(source.getField("url")).startsWith("urn:zotero-pdf-pair:pdf2zh:")
    )
      throw Error("请从英文原文打开中文对照。");
    const previous = children.find(
      (item) =>
        item.isPDFAttachment() &&
        (item.getField("url") === marker ||
          item.attachmentFilename === filename + ".pdf"),
    );
    if (previous) {
      const existing = await previous.getFilePathAsync();
      if (!existing || !(await IOUtils.exists(existing)))
        throw Error("已找到已有译文附件，请先从 Zotero 同步下载。");
      if (openAfter) await SplitViewFactory.openPDFPair(id, previous.id);
      return "reused";
    }
    const library = Zotero.Libraries.get(source.libraryID);
    if (!library || !library.filesEditable)
      throw Error("这个文库不能添加译文附件。");
    const base = new (win().URL)(
      String(get("new_serverip") || "http://127.0.0.1:8890"),
    );
    if (
      base.protocol !== "http:" ||
      !["127.0.0.1", "localhost"].includes(base.hostname) ||
      base.pathname !== "/" ||
      base.search ||
      base.hash ||
      base.username ||
      base.password
    )
      throw Error("中文对照只支持本机 PDF2zh 服务。");
    const provider = translationService(),
      key =
        provider === "siliconflowfree"
          ? undefined
          : account(providerFor(provider));
    const progress = new Zotero.ProgressWindow();
    progress.changeHeadline("PDF2zh 中文对照");
    progress.show();
    const line = new progress.ItemProgress("", "正在准备原文…");
    const pending =
      "zotero-pdf-pair.pdf2zhJob." +
      source.libraryID +
      "." +
      source.key +
      "." +
      hash;
    const saved = String(Zotero.Prefs.get(pending) || "");
    const ticket = saved
      ? JSON.parse(saved)
      : {
          stem:
            "pair-" +
            Zotero.Utilities.generateObjectKey() +
            "-" +
            Zotero.Utilities.generateObjectKey(),
          id: "",
        };
    if (!/^pair-[A-Z0-9]{8}-[A-Z0-9]{8}$/.test(ticket.stem))
      throw Error("翻译任务记录无效。");
    const output = ticket.stem + ".no_watermark.zh-CN.mono.pdf";
    const temp = PathUtils.join(
      Zotero.getTempDirectory().path,
      filename + "-" + ticket.stem + ".pdf",
    );
    const url = base.origin;
    const json = async (suffix: string, init?: any) => {
      const r = await win().fetch(url + suffix, {
        credentials: "omit",
        cache: "no-store",
        redirect: "error",
        ...init,
      });
      if (!r.ok) throw Error("PDF2zh 服务返回 HTTP " + r.status);
      return r.json();
    };
    try {
      await PDF2zhOnDemand.batch(url, async () => {
        // When Zotero restarts, the generated mono can still be downloaded.
        let ready = false;
        if (saved) {
          const listed = await json("/translatedInfo?stem=" + ticket.stem);
          ready =
            Array.isArray(listed.files) &&
            listed.files.some((f: any) => f.fileName === output);
        }
        if (!ready) {
          await PDF2zhOfficial.withService(provider, key, url, async (safe) => {
            if (!saved) {
              const w = win(),
                bytes = await IOUtils.read(path);
              const content = await new Promise<string>((resolve, reject) => {
                const reader = new w.FileReader();
                reader.onload = () => resolve(reader.result);
                reader.onerror = () => reject(Error("读取原文失败"));
                reader.readAsDataURL(
                  new w.Blob([bytes], { type: "application/pdf" }),
                );
              });
              const body = {
                engine: "pdf2zh_next",
                next_service: safe?.service || provider,
                sourceLang: "en",
                targetLang: "zh-CN",
                fileName: ticket.stem + ".pdf",
                fileContent: content,
                mono: true,
                dual: false,
                noMono: false,
                noDual: true,
                compare: false,
                mono_cut: false,
                dual_cut: false,
                crop_compare: false,
                noWatermark: true,
                autoOcr: true,
                qps: Number(get("qps")) || 10,
                asyncJob: true,
                ...(safe ? { llm_api: safe } : {}),
              };
              Zotero.Prefs.set(pending, JSON.stringify(ticket));
              const accepted = await json("/translate", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(body),
              });
              if (accepted.status !== "accepted" || !accepted.taskId)
                throw Error(accepted.message || "服务未确认翻译任务。");
              ticket.id = accepted.taskId;
              Zotero.Prefs.set(pending, JSON.stringify(ticket));
            }
            while (this.alive) {
              const running = (await json("/api/tasks")).tasks || [];
              let job = running.find(
                (t: any) =>
                  t.taskId === ticket.id || t.fileName === ticket.stem + ".pdf",
              );
              if (!job)
                job = ((await json("/api/history")).history || []).find(
                  (t: any) =>
                    t.taskId === ticket.id ||
                    t.fileName === ticket.stem + ".pdf",
                );
              if (!job) {
                Zotero.Prefs.clear(pending);
                throw Error("服务没有这次任务的记录。请确认后再点一次翻译。");
              }
              if (job.finished || job.active === false) {
                if (
                  !(job.fileList || job.result?.fileList || []).includes(output)
                ) {
                  Zotero.Prefs.clear(pending);
                  throw Error(
                    job.message || job.error || "服务未生成中文单语 PDF。",
                  );
                }
                break;
              }
              line.setText(String(job.message || "正在翻译…"));
              line.setProgress(Math.min(99, Number(job.progress) || 0));
              await Zotero.Promise.delay(1250);
            }
            if (!this.alive) throw Error("插件已关闭。");
          });
        }
        const response = await win().fetch(url + "/translatedFile/" + output, {
          redirect: "error",
          credentials: "omit",
          cache: "no-store",
        });
        if (!response.ok) throw Error("读取译文失败；再次打开可继续导入。");
        const bytes = new Uint8Array(await response.arrayBuffer());
        if (
          String.fromCharCode(...bytes.slice(0, 5)) !== "%PDF-" ||
          !String.fromCharCode(...bytes.slice(-1024)).includes("%%EOF")
        )
          throw Error("服务返回了不完整的 PDF。");
        if (
          source.deleted ||
          parent.deleted ||
          source.parentID !== parent.id ||
          (await IOUtils.computeHexDigest(path, "sha256")) !== hash
        )
          throw Error("翻译期间原文已变动，请重新检查附件。");
        await IOUtils.write(temp, bytes);
        const translated = await Zotero.Attachments.importFromFile({
          file: temp,
          parentItemID: parent.id,
          contentType: "application/pdf",
          fileBaseName: filename,
          title:
            "ch - " +
            String(parent.getField("title") || source.attachmentFilename) +
            "（PDF2zh）",
        });
        translated.setField("url", marker);
        await translated.saveTx();
        Zotero.Prefs.clear(pending);
        // Only remove this job's private staging copies in our own service.
        const dir = PathUtils.join(
          Zotero.DataDirectory.dir,
          "pdf2zh-local",
          "server-4.1.8-on1",
          "translated",
        );
        for (const [leaf, digest] of [
          [ticket.stem + ".pdf", hash],
          [output, await IOUtils.computeHexDigest(temp, "sha256")],
        ]) {
          const f = PathUtils.join(dir, leaf);
          try {
            if (
              (await IOUtils.exists(f)) &&
              (await IOUtils.computeHexDigest(f, "sha256")) === digest
            )
              await IOUtils.remove(f);
          } catch (e) {
            Zotero.logError(e as Error);
          }
        }
        line.setProgress(100);
        line.setText("中文 PDF 已保存");
        if (this.alive && openAfter)
          await SplitViewFactory.openPDFPair(id, translated.id);
      });
      return "created";
    } finally {
      progress.startCloseTimer(1500);
      await IOUtils.remove(temp, { ignoreAbsent: true });
    }
  }
}
