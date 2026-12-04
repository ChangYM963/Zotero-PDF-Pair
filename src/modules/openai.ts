import { geometryVersion } from "./paragraphFlow";
import {
  assess,
  type PageReceipt,
  compose,
  previewImage as makePreviewImage,
  promptFor,
  sheetFor,
  refreshedSheet,
  type Scene,
  type Sheet,
} from "./pageLayout";
import { config } from "../../package.json";
import {
  chunks,
  defaultModel,
  digest,
  edition,
  requestTranslation,
  TranslationCache,
  type Segment,
} from "./openaiCache";
import { extractPages, pageImage } from "./openaiPDF";
import { printTranslatedPDF } from "./localPDF";
import { SplitViewFactory } from "./splitView";
const title = "OpenAI 论文翻译";
const pref = "zotero-pdf-pair.openai.model";
const win = () => Zotero.getMainWindow() as any;
const canWrite = (id: number) => {
  const lib = Zotero.Libraries.get(id);
  return !!lib && lib.filesEditable;
};
const say = (text: string) => Services.prompt.alert(win(), title, text);
export class OpenAITranslation {
  private static key = "";
  private static active: Promise<void> | undefined;
  private static paused = false;
  private static alive = false;
  private static event = (evt: any) => {
    if (this.alive && evt.reader?.itemID)
      evt.append({
        label: "OpenAI 文字翻译或打开译文…",
        onCommand: () => void this.start(evt.reader.itemID),
      });
    if (this.alive && evt.reader?.itemID)
      evt.append({
        label: "OpenAI 保版式图文翻译…",
        onCommand: () => void this.start(evt.reader.itemID, true),
      });
    if (this.alive && evt.reader?.itemID)
      evt.append({
        label: "重新排版已译页（免费）…",
        onCommand: () =>
          void this.start(evt.reader.itemID, true, undefined, true),
      });
  };
  static register() {
    if (this.alive) return;
    this.alive = true;
    Zotero.Reader.registerEventListener(
      "createViewContextMenu",
      this.event,
      config.addonID,
    );
    ztoolkit.Menu.register("item", {
      tag: "menuitem",
      id: config.addonRef + "-openai",
      label: "OpenAI 文字翻译或打开译文…",
      commandListener: () => void this.start(),
    });
    ztoolkit.Menu.register("item", {
      tag: "menuitem",
      id: config.addonRef + "-openai-vision",
      label: "OpenAI 保版式图文翻译…",
      commandListener: () => void this.start(undefined, true),
    });
    ztoolkit.Menu.register("item", {
      tag: "menuitem",
      id: config.addonRef + "-cached-layout",
      label: "重新排版已译页（免费）…",
      commandListener: () => void this.start(undefined, true, undefined, true),
    });
    ztoolkit.Menu.register("menuTools", {
      tag: "menuitem",
      id: config.addonRef + "-openai-settings",
      label: "OpenAI 翻译设置…",
      commandListener: () => this.settings(),
    });
    ztoolkit.Menu.register("menuTools", {
      tag: "menuitem",
      id: config.addonRef + "-openai-pause",
      label: "暂停 OpenAI 翻译",
      commandListener: () => {
        if (this.active) {
          this.paused = true;
          say("将在当前请求结束并保存后暂停。");
        } else say("当前没有翻译任务。");
      },
    });
  }
  static async stop() {
    if (this.alive)
      Zotero.Reader.unregisterEventListener(
        "createViewContextMenu",
        this.event,
      );
    this.alive = false;
    this.paused = true;
    this.key = "";
    this.previewDialog?.window?.close();
    this.previewDialog = undefined;
    await this.active;
  }
  private static model() {
    return String(Zotero.Prefs.get(pref) || defaultModel);
  }
  private static settings() {
    if (this.active) {
      say("请在本次任务结束或暂停后修改设置。");
      return;
    }
    const value = { value: this.model() };
    if (
      !Services.prompt.prompt(win(), title, "使用的 OpenAI 模型：", value, "", {
        value: false,
      })
    )
      return;
    const model = value.value.trim();
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,150}$/.test(model)) {
      say("模型名称无效。");
      return;
    }
    const secret = { value: "" };
    if (
      !Services.prompt.promptPassword(
        win(),
        title,
        "API Key（仅在本次 Zotero 会话中使用；留空清除当前 Key）：",
        secret,
      )
    )
      return;
    Zotero.Prefs.set(pref, model);
    this.key = secret.value.trim();
  }
  private static async selected(id?: number) {
    if (id) return Zotero.Items.getAsync(id);
    const items = win().ZoteroPane.getSelectedItems();
    if (items.length !== 1 || !items[0].isPDFAttachment())
      throw new Error("请选中或打开原文 PDF 附件。");
    return items[0];
  }
  private static async target(source: Zotero.Item) {
    if (!source?.isPDFAttachment() || source.deleted || !source.parentID)
      throw new Error("请选择文献条目下的原文 PDF 附件。");
    const parent = await Zotero.Items.getAsync(source.parentID);
    if (!parent || parent.deleted) throw new Error("找不到原文所属的文献。");
    return parent;
  }
  static start(
    id?: number,
    vision = false,
    repairPage?: number,
    localOnly = false,
  ) {
    if (this.active) {
      say("翻译正在进行；无需重复启动。");
      return this.active;
    }
    if (!this.alive) return;
    this.paused = false;
    this.active = this.process(id, vision, false, repairPage, localOnly)
      .catch((e) => {
        if (this.alive) say(String(e?.message || e));
      })
      .finally(() => {
        this.active = undefined;
      });
    return this.active;
  }
  private static choice(
    count: number,
    chars: number,
    total: number,
    uncertain: boolean,
    vision: boolean,
    layout = false,
  ) {
    const P = Services.prompt as any;
    const flags =
      P.BUTTON_POS_0 * P.BUTTON_TITLE_IS_STRING +
      P.BUTTON_POS_1 * P.BUTTON_TITLE_CANCEL +
      P.BUTTON_POS_2 * P.BUTTON_TITLE_IS_STRING +
      P.BUTTON_POS_1_DEFAULT;
    return Services.prompt.confirmEx(
      win(),
      title,
      "模型：" +
        this.model() +
        "。共 " +
        total +
        " 段待核对，仅需发送 " +
        count +
        " 段（约 " +
        chars.toLocaleString() +
        " 个提取字符）。\n\n" +
        (vision
          ? "图文模式将把所选原页图像及文字发送给 OpenAI，包含图注、图内文字和扫描页识读。图像会额外计入输入用量。"
          : "文字模式仅发送提取的文字，不发送图片。") +
        (layout ? "译文将按原页位置排版；旧纯文本缓存不含位置。" : "") +
        "按 API 实际用量计费。" +
        (uncertain ? "\n上次有一段未收到完整结果；重试该段可能再次计费。" : ""),
      flags,
      "翻译剩余全部",
      "",
      "试译一页…",
      "",
      { value: false },
    );
  }
  private static chooseExisting(items: Zotero.Item[]): number {
    if (!items.length) return -1;
    const result = { value: 0 };
    if (
      !Services.prompt.select(
        win(),
        title,
        "找到同一文献的中文 PDF。选择附件即可打开，无需调用 API。",
        items
          .map(
            (x) => String(x.getField("title")) + " · " + x.attachmentFilename,
          )
          .concat("另用 OpenAI 生成新译文…"),
        result,
      )
    )
      return -2;
    return result.value === items.length ? -1 : result.value;
  }
  private static pickPage(first: number, total: number): number {
    const num = { value: String(first + 1) };
    if (
      !Services.prompt.prompt(
        win(),
        title,
        "输入要试译的原文页号（1–" + total + "）。可直接选有图的那一页：",
        num,
        "",
        { value: false },
      )
    )
      return -1;
    const n = Number(num.value);
    if (!Number.isInteger(n) || n < 1 || n > total)
      throw new Error("页号超出范围。");
    return n - 1;
  }
  private static getKey() {
    if (!this.key) {
      const val = { value: "" };
      if (
        !Services.prompt.promptPassword(
          win(),
          title,
          "输入你的 OpenAI API Key（仅本次会话有效，不写入文件）：",
          val,
        )
      )
        return "";
      this.key = val.value.trim();
      if (!this.key) throw new Error("未输入 API Key，没有发送请求。");
    }
    return this.key;
  }
  private static confirmRepair = (message: string) =>
    Services.prompt.confirm(win(), title, message);
  private static request = requestTranslation;
  private static open = (s: number, t: number) =>
    SplitViewFactory.openPDFPair(s, t);
  private static pickExport = (page: number) =>
    new ztoolkit.FilePicker(
      "另存本页译文（选择新文件名）",
      "save",
      [["PDF", "*.pdf"]],
      "译文-第" + (page + 1) + "页.pdf",
      this.previewDialog?.window,
    ).open();
  private static async exportPage(scene: Scene, i: number) {
    const selected = await this.pickExport(i);
    if (!selected) return;
    const target = /\.pdf$/i.test(selected) ? selected : selected + ".pdf";
    const temp = await IOUtils.createUniqueFile(
      Zotero.getTempDirectory().path,
      "translated-page.pdf",
    );
    try {
      await printTranslatedPDF([""], temp, async () => scene);
      await IOUtils.copy(temp, target, { noOverwrite: true });
    } finally {
      await IOUtils.remove(temp, { ignoreAbsent: true });
    }
  }
  private static previewDialog: any;
  private static async preview(
    text: string,
    image?: string,
    translated?: string,
    widthRatio = 1,
    repair?: { label: string; run: () => void },
    save?: () => Promise<void>,
  ) {
    this.previewDialog?.window?.close();
    const data: any = {};
    const dialog = new ztoolkit.Dialog(1, 1)
      .addCell(0, 0, { tag: "div", id: "openai-page-preview" })
      .setDialogData(data)
      .open("OpenAI 单页试译", {
        width: image ? 1050 : 700,
        height: 680,
        centerscreen: true,
        resizable: true,
        fitContent: false,
        noDialogMode: true,
      });
    this.previewDialog = dialog;
    await data.loadLock.promise;
    const doc = dialog.window.document,
      root = doc.getElementById("openai-page-preview") as HTMLElement;
    if (!root) return;
    if (translated && image) {
      root.style.cssText =
        "padding:8px;height:88vh;display:flex;flex-direction:column;box-sizing:border-box";
      const el = (tag: string, parent: HTMLElement) => {
        const n = doc.createElementNS(
          "http://www.w3.org/1999/xhtml",
          tag,
        ) as HTMLElement;
        parent.appendChild(n);
        return n;
      };
      const bar = el("header", root);
      bar.style.cssText =
        "display:flex;align-items:center;gap:12px;padding:6px 0";
      el("span", bar).textContent = text;
      if (repair) {
        const btn = el("button", bar) as HTMLButtonElement;
        btn.textContent = repair.label;
        btn.onclick = repair.run;
      }
      if (save) {
        const btn = el("button", bar) as HTMLButtonElement;
        btn.textContent = "另存本页 PDF…";
        btn.onclick = async () => {
          btn.disabled = true;
          try {
            await save();
          } catch (err) {
            say(String(err));
          } finally {
            btn.disabled = false;
          }
        };
      }
      const zoom = el("button", bar) as HTMLButtonElement;
      zoom.textContent = "放大到 150%";
      const scroller = el("article", root);
      scroller.setAttribute("aria-label", text);
      scroller.style.cssText = "flex:1;overflow:auto;background:#eee";
      const spread = el("div", scroller);
      spread.style.cssText =
        "display:flex;gap:8px;align-items:flex-start;padding:8px;box-sizing:border-box";
      for (const [label, url] of [
        ["原文", image],
        ["保版式译文", translated],
      ]) {
        const pane = el("section", spread);
        pane.style.cssText =
          "flex:" + (url === translated ? widthRatio : 1) + ";min-width:0";
        el("strong", pane).textContent = label;
        const img = el("img", pane) as HTMLImageElement;
        img.src = url;
        img.alt = label;
        img.style.cssText = "width:100%;display:block;margin-top:4px";
      }
      zoom.onclick = () => {
        const bigger = spread.style.width !== "150%";
        spread.style.width = bigger ? "150%" : "100%";
        zoom.textContent = bigger ? "适应窗口" : "放大到 150%";
      };
      return;
    }
    root.style.cssText =
      "display:flex;gap:20px;height:88vh;padding:12px;box-sizing:border-box;overflow:hidden;";
    if (image) {
      const img = doc.createElementNS(
        "http://www.w3.org/1999/xhtml",
        "img",
      ) as HTMLImageElement;
      img.alt = "原文页";
      img.src = image;
      img.style.cssText =
        "width:48%;height:100%;object-fit:contain;object-position:top;";
      root.appendChild(img);
    }
    const body = doc.createElementNS(
      "http://www.w3.org/1999/xhtml",
      "article",
    ) as HTMLElement;
    body.textContent = text;
    body.style.cssText =
      "flex:1;min-width:0;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;font:15px/1.7 system-ui;user-select:text;";
    root.appendChild(body);
  }
  private static async process(
    id?: number,
    vision = false,
    legacyOnly = false,
    repairPage?: number,
    localOnly = false,
  ) {
    const layout = vision && !legacyOnly;
    const source = await this.selected(id);
    const parent = await this.target(source);
    const path = await source.getFilePathAsync();
    if (!path || !(await IOUtils.exists(path)))
      throw new Error("原文 PDF 尚未下载到本机。");
    const fileHash = await IOUtils.computeHexDigest(path, "sha256");
    const model = this.model();
    const fingerprint = await digest(
      [
        edition,
        layout ? "image-layout-1" : vision ? "image-v1" : "text",
        model,
        fileHash,
      ].join("|"),
    );
    const marker =
      "urn:zotero-pdf-pair:openai:" +
      source.key +
      ":" +
      fingerprint +
      (layout ? ":flow2" : "");
    const basename =
      "ch-openai-" +
      source.key +
      "-" +
      fingerprint.slice(0, 24) +
      (layout ? "-flow2" : "");
    const siblings = (
      await Zotero.Items.getAsync(parent.getAttachments())
    ).filter((i) => i.isPDFAttachment() && !i.deleted && i.id !== source.id);
    const existing = siblings.find(
      (i) =>
        i.getField("url") === marker ||
        i.attachmentFilename === basename + ".pdf",
    );
    if (!localOnly && existing && (await existing.fileExists())) {
      await this.open(source.id, existing.id);
      return;
    }
    if (layout && !localOnly) {
      const old = await digest(
        [edition, "image-v1", model, fileHash].join("|"),
      );
      const oldPath = PathUtils.join(
        Zotero.getProfileDirectory().path,
        "zotero-pdf-pair-openai",
        old + ".json",
      );
      const oldFile = siblings.find(
        (i) =>
          i.getField("url") ===
            "urn:zotero-pdf-pair:openai:" + source.key + ":" + old ||
          i.attachmentFilename ===
            "ch-openai-" + source.key + "-" + old.slice(0, 24) + ".pdf",
      );
      if (
        (oldFile || (await IOUtils.exists(oldPath))) &&
        !(await IOUtils.exists(
          PathUtils.join(
            Zotero.getProfileDirectory().path,
            "zotero-pdf-pair-openai",
            fingerprint + ".json",
          ),
        ))
      ) {
        const sel = { value: 0 };
        if (
          !Services.prompt.select(
            win(),
            title,
            "旧版译文没有段落坐标，无法可靠地自动放回原处。可以免费查看旧译，或选择新排版，再决定试译哪一页。",
            ["查看旧译（不调用 API）", "生成保版式译文…"],
            sel,
          )
        )
          return;
        if (sel.value === 0) {
          await this.process(id, true, true);
          return;
        }
      }
    }
    const alternatives = siblings.filter(
      (i) =>
        !String(i.getField("url")).startsWith("urn:zotero-pdf-pair:openai:") &&
        !/^ch-openai-/i.test(i.attachmentFilename) &&
        [i.attachmentFilename, i.getField("title")].some((s) =>
          /^(ch|zh(?:-cn)?)[\s_-]|中文|译文/i.test(String(s)),
        ),
    );
    const chosen =
      legacyOnly || localOnly ? -1 : this.chooseExisting(alternatives);
    if (chosen === -2) return;
    if (chosen >= 0) {
      await this.open(source.id, alternatives[chosen].id);
      return;
    }
    if (!localOnly && (!parent.isEditable() || !canWrite(parent.libraryID)))
      throw new Error("此文献库不允许添加译文附件，未调用 API。");
    const pages = await extractPages(source, vision);
    const parts: Segment[] = [];
    for (let page = 0; page < pages.length; page++) {
      if (vision)
        parts.push({
          page,
          text: pages[page],
          id: await digest("page-image:" + page),
        });
      else
        for (const text of chunks(pages[page]))
          parts.push({ page, text, id: await digest(text) });
    }
    const dir = PathUtils.join(
      Zotero.getProfileDirectory().path,
      "zotero-pdf-pair-openai",
    );
    await IOUtils.makeDirectory(dir, { ignoreExisting: true });
    const cache = new TranslationCache(
      PathUtils.join(dir, fingerprint + ".json"),
    );
    await cache.load();
    const unique = [...new Map(parts.map((p) => [p.id, p])).values()];
    const entryAt = (i: number) => {
      const part = parts.find((p) => p.page === i);
      if (!part || !cache.data.parts[part.id])
        throw new Error("找不到该页已保存的回复。");
      return {
        part,
        cached: cache.data.parts[part.id],
        receipt: JSON.parse(cache.data.parts[part.id].text) as PageReceipt,
      };
    };
    const missing = unique.filter((p) => !cache.data.parts[p.id]);
    let previewPage = -1;
    let mode = 0,
      key = "";
    if (!this.alive || this.paused) return;
    if (localOnly) {
      const cached = parts.filter((p) => cache.data.parts[p.id]);
      if (!layout || !cached.length) {
        say("当前文件和模型没有可重排的保版式译页，未调用 API。");
        return;
      }
      mode = 2;
      previewPage =
        cached.length === 1
          ? cached[0].page
          : this.pickPage(cached[0].page, pages.length);
      if (previewPage < 0) return;
      if (!cached.some((p) => p.page === previewPage)) {
        say(
          "该页尚未翻译。已有缓存的页：" +
            cached.map((p) => p.page + 1).join("、") +
            "。未调用 API。",
        );
        return;
      }
    } else if (repairPage !== undefined) {
      if (
        !layout ||
        !Number.isInteger(repairPage) ||
        repairPage < 0 ||
        repairPage >= pages.length
      )
        throw new Error("补译页号无效。");
      const { receipt } = entryAt(repairPage),
        review = assess(receipt);
      if (!review.broken && !review.missing.length) {
        say("这一页已经完整，不需要调用 API。");
        return;
      }
      const msg = review.broken
        ? "保存的回复无法读取。重新发送这一页（含图片）将再次计费。"
        : "仅发送第 " +
          (repairPage + 1) +
          " 页缺少的 " +
          review.missing.length +
          " 个文字段落，不发送图片或已译部分。";
      if (!this.confirmRepair(msg + "\n是否允许这一次 API 请求？")) return;
      mode = 2;
      previewPage = repairPage;
      key = this.getKey();
      if (!key) return;
    } else if (legacyOnly) {
      const cached = parts.filter((p) => cache.data.parts[p.id]);
      if (!cached.length) {
        say("没有找到已保存的旧译页。");
        return;
      }
      mode = 2;
      previewPage = this.pickPage(cached[0].page, pages.length);
      if (previewPage < 0) return;
      if (!cached.some((p) => p.page === previewPage)) {
        say(
          "此页没有旧译缓存，未调用 API。已有页：" +
            cached.map((p) => p.page + 1).join("、"),
        );
        return;
      }
    } else if (missing.length) {
      mode = this.choice(
        missing.length,
        missing.reduce((a, p) => a + p.text.length, 0),
        unique.length,
        !!cache.data.uncertain,
        vision,
        layout,
      );
      if (mode !== 0 && mode !== 2) return;
      if (mode === 2) {
        previewPage = this.pickPage(missing[0].page, pages.length);
        if (previewPage < 0) return;
      }
      if (mode !== 2 || missing.some((p) => p.page === previewPage)) {
        key = this.getKey();
        if (!key) return;
      }
    }
    let reader: Promise<any> | undefined;
    const partsByPage = new Map(parts.map((p) => [p.page, p]));
    const sceneFor = async (i: number, image?: string) => {
      const entry = partsByPage.get(i);
      if (!entry) throw new Error("缺少该页的排版记录。");
      const receipt = entryAt(i).receipt,
        { sheet } = receipt,
        report = assess(receipt);
      let renderSheet = sheet;
      if (sheet.geometry !== geometryVersion) {
        reader ??=
          (Zotero as any).SDT?.getReader(source.id, { isPriority: true }) ||
          Promise.resolve(null);
        renderSheet = refreshedSheet(sheet, await sheetFor(await reader, i));
      }
      return compose(
        image || (await pageImage(source, i)),
        renderSheet,
        report.reply,
        report.unplaced,
      );
    };
    const progress = new (Zotero as any).ProgressWindow({
      closeOnClick: false,
    });
    progress.changeHeadline(title);
    progress.show();
    const row = new progress.ItemProgress(null, "正在准备译文…");
    try {
      let previewImage: string | undefined;
      let input = 0,
        output = 0;
      if (repairPage !== undefined) {
        const { part, cached, receipt } = entryAt(repairPage),
          report = assess(receipt);
        const subset = report.broken
          ? receipt.sheet
          : {
              ...receipt.sheet,
              anchors: receipt.sheet.anchors.filter((a) =>
                report.missing.includes(a.id),
              ),
            };
        const image = report.broken
          ? await pageImage(source, repairPage)
          : undefined;
        if (this.paused || !this.alive) return;
        const value = await this.request(
          key,
          model,
          promptFor(subset),
          image,
          subset.anchors.map((a) => a.id),
        );
        input += value.input;
        output += value.output;
        const saved: PageReceipt = report.broken
          ? { sheet: subset, raw: value.text }
          : { ...receipt, patches: [...(receipt.patches || []), value.text] };
        await cache.storePart(part.id, {
          text: JSON.stringify(saved),
          input: cached.input + value.input,
          output: cached.output + value.output,
        });
      }
      await cache.translate(
        mode === 2 ? parts.filter((p) => p.page === previewPage) : parts,
        async (text, part) => {
          if (localOnly) throw new Error("仅重排模式不发送翻译请求。");
          const image = vision ? await pageImage(source, part.page) : undefined;
          if (this.paused || !this.alive) throw new Error("已暂停。");
          if (mode === 2) previewImage = image;
          let sheet: Sheet | undefined;
          if (layout) {
            reader ??=
              (Zotero as any).SDT?.getReader(source.id, { isPriority: true }) ||
              Promise.resolve(null);
            sheet = await sheetFor(await reader, part.page);
          }
          const value = await this.request(
            key,
            model,
            sheet ? promptFor(sheet) : text,
            image,
            sheet?.anchors.map((a) => a.id),
          );
          if (sheet)
            value.text = JSON.stringify({
              sheet,
              raw: value.text, // Persist the provider response before local validation.
            });
          input += value.input;
          output += value.output;
          return value;
        },
        (done, total) => {
          row.setProgress((100 * done) / total);
          row.setText("已保存 " + done + "/" + total + " 段");
        },
        () => this.paused || !this.alive,
      );
      if (!this.alive || this.paused) return;
      const usage = "本次输入 " + input + " / 输出 " + output + " tokens";
      if (layout && mode !== 2) {
        // An incomplete page must never be published as a finished translation.
        const partial = parts.find((p) => {
          const a = assess(entryAt(p.page).receipt);
          return a.broken || a.missing.length;
        });
        if (partial) {
          previewPage = partial.page;
          mode = 2;
        }
      }
      if (mode === 2 && layout) {
        const report = assess(entryAt(previewPage).receipt);
        const needsRepair = report.broken || report.missing.length > 0;
        const repairAction = needsRepair
          ? {
              label: report.broken ? "重新请求本页…" : "仅补译缺段…",
              run: () => {
                void this.start(source.id, true, previewPage);
              },
            }
          : undefined;
        const scene = await sceneFor(previewPage, previewImage);
        await this.preview(
          "第 " +
            (previewPage + 1) +
            " 页试译 · " +
            usage +
            (report.issues.length
              ? "。" + report.issues.join("；") + "。回复已保存，未自动重试。"
              : ""),
          scene.image,
          await makePreviewImage(scene),
          scene.w / scene.ow,
          localOnly ? undefined : repairAction,
          () => this.exportPage(scene, previewPage),
        );
        return;
      }
      if (mode === 2) {
        await this.preview(
          "第 " +
            (previewPage + 1) +
            " 页试译 · " +
            usage +
            "\n\n" +
            (parts
              .filter((p) => p.page === previewPage)
              .map((p) => cache.data.parts[p.id].text)
              .join("\n\n") || "本页没有可提取的文字。") +
            "\n\n已保存。再次选择同一命令即可继续全文翻译。",
          vision
            ? previewImage || (await pageImage(source, previewPage))
            : undefined,
        );
        return;
      }
      const parentNow = await this.target(source);
      const currentPath = await source.getFilePathAsync();
      if (
        parentNow.id !== parent.id ||
        !parentNow.isEditable() ||
        !canWrite(parent.libraryID) ||
        !currentPath ||
        (await IOUtils.computeHexDigest(currentPath, "sha256")) !== fileHash
      )
        throw new Error("原文、所属文献或写入权限已变化。已保留缓存，未归档。");
      const pageText = pages.map(() => "");
      for (const p of parts)
        pageText[p.page] +=
          (pageText[p.page] ? "\n\n" : "") + cache.data.parts[p.id].text;
      row.setText("正在生成中文 PDF…");
      const temp = await IOUtils.createUniqueFile(
        Zotero.getTempDirectory().path,
        "openai-translation.pdf",
      );
      let attached;
      try {
        await printTranslatedPDF(
          layout ? pages.map(() => "") : pageText,
          temp,
          layout ? (i) => sceneFor(i) : undefined,
        );
        if (!this.alive || this.paused) return;
        attached = await Zotero.Attachments.importFromFile({
          file: temp,
          parentItemID: parent.id,
          fileBaseName: basename,
          contentType: "application/pdf",
          title:
            "ch - " +
            parent.getField("title") +
            "（OpenAI · " +
            model +
            (layout ? " · 保版式）" : vision ? " · 图文）" : " · 文字）"),
        });
        attached.setField("url", marker);
        await attached.saveTx();
      } finally {
        await IOUtils.remove(temp, { ignoreAbsent: true });
      }
      row.setText("译文已保存 · " + usage);
      if (this.alive && !this.paused) await this.open(source.id, attached.id);
    } finally {
      progress.startCloseTimer(3500);
    }
  }
}
