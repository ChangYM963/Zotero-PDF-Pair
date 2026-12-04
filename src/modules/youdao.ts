import { config } from "../../package.json";
import { SplitViewFactory } from "./splitView";
import { YoudaoTaskStore, type YoudaoTask } from "./youdaoTaskStore";

const WEBSITE = "https://fanyi.youdao.com/";
const STATUS: Record<string, string> = {
  pending: "等待译文",
  importing: "正在核对导入状态",
  complete: "已导入",
  cancelled: "已取消",
  expired: "副本已过期清理",
};

/** The website handles translation with the user's existing membership. */
export class YoudaoIntegration {
  private static store: YoudaoTaskStore;
  private static timer: number | undefined;
  private static timerWindow: Window | undefined;
  private static alive = false;
  private static busy = false;
  private static pollWork: Promise<void> | undefined;
  private static actionWork: Promise<void> | undefined;
  private static cleanupCheckedAt = 0;
  private static dialog: any;
  private static message = "";
  private static unmatched: string[] = [];
  private static focusedTask: string | undefined;
  private static readerMenu = (event: any) => {
    if (!this.alive || !event.reader?.itemID) return;
    event.append({
      label: "用有道全文翻译…",
      onCommand: () => {
        void this.prepare(event.reader.itemID);
      },
    });
  };

  // Isolated host tests use the exact packaged class with their own workspace directory.
  static createStore(root: string) {
    return new YoudaoTaskStore(root);
  }

  static async start() {
    if (this.alive) return;
    this.store = new YoudaoTaskStore(
      PathUtils.join(
        Zotero.getProfileDirectory().path,
        "zotero-pdf-pair-youdao",
      ),
    );
    await this.store.init();
    await this.store.cleanupExpired();
    this.cleanupCheckedAt = Date.now();
    this.alive = true;
    Zotero.Reader.registerEventListener(
      "createViewContextMenu",
      this.readerMenu,
      config.addonID,
    );
    ztoolkit.Menu.register("menuTools", {
      tag: "menuitem",
      id: `${config.addonRef}-youdao-manager`,
      label: "有道翻译任务…",
      commandListener: () => {
        void this.showManager();
      },
    });
    ztoolkit.Menu.register("item", {
      tag: "menuitem",
      id: `${config.addonRef}-youdao-prepare`,
      label: "用有道全文翻译…",
      commandListener: () => {
        void this.prepare();
      },
    });
    this.timerWindow = Zotero.getMainWindow();
    this.timer = this.timerWindow.setInterval(() => {
      void this.poll();
    }, 3000);
  }

  static async stop() {
    this.alive = false;
    if (this.timer !== undefined) this.timerWindow?.clearInterval(this.timer);
    this.timer = undefined;
    Zotero.Reader.unregisterEventListener(
      "createViewContextMenu",
      this.readerMenu,
    );
    this.dialog?.window?.close();
    this.dialog = undefined;
    await this.pollWork;
    await this.actionWork;
  }

  private static async currentPDF(itemID?: number): Promise<Zotero.Item> {
    if (itemID) return Zotero.Items.getAsync(itemID);
    const win = Zotero.getMainWindow();
    const tabID = (win as any).Zotero_Tabs?.selectedID;
    const reader = tabID && Zotero.Reader.getByTabID(tabID);
    if (reader?.itemID) return Zotero.Items.getAsync(reader.itemID);
    const selected = win.ZoteroPane.getSelectedItems();
    if (selected.length === 1 && selected[0].isPDFAttachment())
      return selected[0];
    throw new Error("请先打开原文 PDF，或在文献库中选中原文 PDF 附件。");
  }

  static async prepare(itemID?: number) {
    await this.showManager();
    await this.action(async () => {
      const source = await this.currentPDF(itemID);
      const task = await this.store.create(source);
      this.focusedTask = task.id;
      Zotero.Utilities.Internal.copyTextToClipboard(
        this.store.uploadPath(task),
      );
      Zotero.launchURL(WEBSITE);
      this.message =
        "已准备原文并复制文件路径。在有道文档翻译的上传文件框中粘贴路径即可。";
    });
  }

  private static async action(callback: () => Promise<unknown> | unknown) {
    if (this.busy) return;
    this.busy = true;
    this.render();
    this.actionWork = (async () => {
      try {
        await this.pollWork;
        if (!this.alive) return;
        await callback();
      } catch (error) {
        Zotero.logError(error as Error);
        this.message = error instanceof Error ? error.message : String(error);
      } finally {
        this.busy = false;
        this.render();
      }
    })();
    try {
      await this.actionWork;
    } finally {
      this.actionWork = undefined;
    }
  }

  static async openCompleted(task: YoudaoTask, attachment?: Zotero.Item) {
    const source = await Zotero.Items.getByLibraryAndKeyAsync(
      task.libraryID,
      task.sourceKey,
    );
    const translated =
      attachment ||
      (task.resultKey &&
        (await Zotero.Items.getByLibraryAndKeyAsync(
          task.libraryID,
          task.resultKey,
        )));
    if (!source || !translated)
      throw new Error("原文或已导入的译文已被删除，无法打开对照。");
    return SplitViewFactory.openPDFPair(source.id, translated.id);
  }

  static async poll() {
    if (!this.alive || this.busy || this.pollWork) return;
    this.pollWork = (async () => {
      try {
        if (Date.now() - this.cleanupCheckedAt > 60 * 60 * 1000) {
          await this.store.cleanupExpired();
          this.cleanupCheckedAt = Date.now();
        }
        if (
          !this.store
            .list()
            .some(
              (task) =>
                task.status === "pending" || task.status === "importing",
            )
        )
          return;
        const result = await this.store.scanInbox();
        this.unmatched = result.unmatched;
        if (result.errors.length) this.message = result.errors.join("\n");
        for (const { task, attachment } of result.imported) {
          if (!this.alive) break;
          this.message = `已导入译文：${task.sourceTitle}。${task.cleanupPending ? "临时副本清理待重试。" : "临时副本已清理。"}`;
          try {
            await this.openCompleted(task, attachment);
          } catch (error) {
            this.message += ` 对照未能打开：${String(error)}`;
          }
        }
      } catch (error) {
        Zotero.logError(error as Error);
        this.message = String(error);
      } finally {
        this.render();
      }
    })();
    try {
      await this.pollWork;
    } finally {
      this.pollWork = undefined;
    }
  }

  private static async chooseTranslation(task: YoudaoTask) {
    const file = await new ztoolkit.FilePicker(
      "选择这篇论文的有道译文 PDF",
      "open",
      [["PDF", "*.pdf"]],
      undefined,
      this.dialog?.window,
      undefined,
      this.store.inboxPath(),
    ).open();
    if (!file) return;
    await this.action(async () => {
      const attachment = await this.store.importTranslation(task.id, file);
      const updated = this.store.list().find((entry) => entry.id === task.id)!;
      this.message = updated.cleanupPending
        ? "译文已导入；副本清理待重试。"
        : "译文已导入，临时副本已清理。";
      await this.openCompleted(updated, attachment);
    });
  }

  static async showManager() {
    if (!this.alive) await this.start();
    if (this.dialog?.window && !this.dialog.window.closed) {
      this.dialog.window.focus();
      this.render();
      return this.dialog.window;
    }
    const data: any = {
      loadCallback: () => this.render(),
      unloadCallback: () => {
        this.dialog = undefined;
      },
    };
    this.dialog = new ztoolkit.Dialog(1, 1)
      .addCell(0, 0, {
        tag: "div",
        id: "pdf-pair-youdao",
        styles: { width: "100%", height: "100%", overflow: "auto" },
      })
      .setDialogData(data)
      .open("有道翻译任务 · PDF 对照阅读", {
        width: 880,
        height: 650,
        centerscreen: true,
        resizable: true,
        fitContent: false,
        noDialogMode: true,
      });
    await data.loadLock.promise;
    this.render();
    return this.dialog?.window;
  }

  private static render() {
    const doc: Document | undefined = this.dialog?.window?.document;
    const root = doc?.getElementById("pdf-pair-youdao") as
      | HTMLElement
      | null
      | undefined;
    if (!doc || !root || !this.store) return;
    root.replaceChildren();
    root.style.cssText =
      "padding:18px;box-sizing:border-box;min-width:600px;max-height:90vh;overflow:auto;font:14px/1.55 system-ui;color:var(--color-text-primary,CanvasText);";
    const element = (tag: string, text = "", parent: HTMLElement = root) => {
      const node = doc.createElementNS(
        "http://www.w3.org/1999/xhtml",
        tag,
      ) as HTMLElement;
      node.textContent = text;
      parent.appendChild(node);
      return node;
    };
    const buttons = (parent: HTMLElement) => {
      const box = element("div", "", parent);
      box.style.cssText = "display:flex;gap:8px;flex-wrap:wrap;margin:10px 0;";
      return box;
    };
    const button = (
      parent: HTMLElement,
      label: string,
      action: () => unknown,
      key?: string,
    ) => {
      const btn = element("button", label, parent) as HTMLButtonElement;
      btn.disabled = this.busy;
      if (key) btn.dataset.action = key;
      btn.style.cssText = "padding:6px 10px;cursor:pointer;";
      btn.addEventListener("click", () => {
        Promise.resolve()
          .then(action)
          .catch((error) => {
            this.message = String(error);
            this.render();
          });
      });
      return btn;
    };
    element("h2", "有道全文翻译");
    element(
      "p",
      "用现有会员在有道网页上传、翻译。把译文 PDF 保存到下方接收文件夹，保留文件名中的 YD-编号，插件会自动归档并打开对照。",
    );
    const top = buttons(root);
    button(top, "准备当前原文 PDF", () => this.prepare(), "prepare");
    button(top, "打开有道网页", () => Zotero.launchURL(WEBSITE));
    button(top, "检查新译文", () => this.poll(), "scan");
    element("strong", "译文接收文件夹");
    const path = element("input") as HTMLInputElement;
    path.readOnly = true;
    path.value = this.store.inboxPath();
    path.style.cssText =
      "display:block;width:100%;box-sizing:border-box;margin-top:6px;padding:7px;";
    const folderButtons = buttons(root);
    button(folderButtons, "复制接收文件夹路径", () => {
      Zotero.Utilities.Internal.copyTextToClipboard(this.store.inboxPath());
      this.message = "已复制接收文件夹路径。";
      this.render();
    });
    button(folderButtons, "打开接收文件夹", () =>
      Zotero.launchFile(this.store.inboxPath()),
    );
    element(
      "p",
      "清理规则：导入成功或取消任务后删除临时原文副本；未完成的副本保留 7 天。关闭此窗口后仍会接收译文，Zotero 退出期间暂停。原文和已下载的译文保留。",
    ).style.opacity = ".75";
    if (this.message) {
      const status = element("p", this.message);
      status.dataset.role = "message";
      status.style.cssText =
        "white-space:pre-wrap;padding:10px;border:1px solid #aaa;border-radius:6px;";
      status.setAttribute("role", "status");
    }
    if (this.unmatched.length)
      element(
        "p",
        `有 ${this.unmatched.length} 个 PDF 无法按编号匹配。请在对应任务中点击“选择译文 PDF”指定文件。`,
      );
    const tasks = this.store
      .list()
      .slice()
      .sort(
        (a, b) =>
          Number(b.id === this.focusedTask) -
            Number(a.id === this.focusedTask) || b.createdAt - a.createdAt,
      );
    if (!tasks.length)
      element("p", "暂无翻译任务。打开原文 PDF 后，点击“准备当前原文 PDF”。");
    for (const task of tasks.slice(0, 60)) {
      const card = element("section");
      card.dataset.taskId = task.id;
      card.style.cssText =
        "border:1px solid #bbb;border-radius:8px;padding:12px;margin:12px 0;";
      element("strong", task.sourceTitle || task.id, card);
      element(
        "div",
        `${STATUS[task.status] || task.status} · ${task.id} · ${new Date(task.createdAt).toLocaleString()}`,
        card,
      ).style.opacity = ".75";
      if (task.cleanupPending)
        element("div", "副本清理待重试；被改动的文件不会自动删除。", card);
      if (task.error) element("div", task.error, card);
      const actions = buttons(card);
      if (task.status === "pending") {
        button(
          actions,
          "复制原文路径",
          () => {
            Zotero.Utilities.Internal.copyTextToClipboard(
              this.store.uploadPath(task),
            );
            this.message = "已复制待上传副本路径。";
            this.render();
          },
          "copy-source",
        );
        button(actions, "打开副本位置", () =>
          Zotero.File.reveal(this.store.uploadPath(task)),
        );
        button(
          actions,
          "选择译文 PDF…",
          () => this.chooseTranslation(task),
          "import",
        );
        button(
          actions,
          "取消并清理副本",
          () =>
            this.action(async () => {
              await this.store.cancel(task.id);
              this.message = "任务已取消，已清理可安全删除的临时副本。";
            }),
          "cancel",
        );
      } else if (task.status === "importing") {
        button(
          actions,
          "检查附件后取消此任务",
          () =>
            this.action(async () => {
              await this.store.cancel(task.id);
              this.message = "已核对任务状态并清理可安全删除的副本。";
            }),
          "cancel",
        );
      } else if (task.status === "complete") {
        button(
          actions,
          "打开对照阅读",
          () => this.action(() => this.openCompleted(task)),
          "open-pair",
        );
      } else if (task.status === "expired" || task.status === "cancelled") {
        button(actions, "重新准备原文", async () => {
          const source = await Zotero.Items.getByLibraryAndKeyAsync(
            task.libraryID,
            task.sourceKey,
          );
          if (!source) throw new Error("原文附件已不存在。");
          await this.prepare(source.id);
        });
      }
    }
  }
}
