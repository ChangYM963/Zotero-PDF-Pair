/**
 * Local, opt-in handoff to the user's Youdao website membership.
 * No network calls are made here. Only plugin-owned staging files are removed.
 */
export type YoudaoTaskStatus =
  | "pending"
  | "importing"
  | "complete"
  | "cancelled"
  | "expired";

export interface YoudaoTask {
  id: string;
  libraryID: number;
  sourceKey: string;
  parentKey: string;
  sourceTitle: string;
  createdAt: number;
  status: YoudaoTaskStatus;
  uploadName: string;
  uploadHash: string;
  resultKey?: string;
  error?: string;
  cleanupPending?: boolean;
  importName?: string;
  importHash?: string;
}

export interface YoudaoScanResult {
  imported: Array<{ task: YoudaoTask; attachment: Zotero.Item }>;
  unmatched: string[];
  errors: string[];
}

type Observation = { size: number; modified: number; since: number };
const TASK_ID = /^YD-[A-F0-9]{16}$/;
const HASH = /^[a-f0-9]{64}$/;
const STABLE_MS = 1000;
const EXPIRY_MS = 7 * 24 * 60 * 60 * 1000;
const MARKER = "urn:zotero-pdf-pair:youdao:";
const TERMINAL = new Set<YoudaoTaskStatus>([
  "complete",
  "cancelled",
  "expired",
]);

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function samePath(a: string, b: string): boolean {
  const normalize = (path: string) => {
    const normalized = PathUtils.normalize(path).replace(/[\\/]+$/, "");
    return Zotero.isWin ? normalized.toLowerCase() : normalized;
  };
  return normalize(a) === normalize(b);
}

function leafName(name: string): boolean {
  return !!name && name !== "." && name !== ".." && !/[\\/:]/.test(name);
}

/** A single store instance serializes all state and file mutations. */
export class YoudaoTaskStore {
  private readonly root: string;
  private tasks: YoudaoTask[] = [];
  private observations = new Map<string, Observation>();
  private failedObservations = new Map<
    string,
    { size: number; modified: number; error: string }
  >();
  private queue: Promise<unknown> = Promise.resolve();
  private initialized = false;

  constructor(root: string) {
    if (!PathUtils.isAbsolute(root)) {
      throw new Error("任务目录必须使用绝对路径。");
    }
    this.root = PathUtils.normalize(root);
    if (!PathUtils.parent(this.root)) {
      throw new Error("不能把磁盘根目录用作翻译任务目录。");
    }
  }

  list(): YoudaoTask[] {
    return this.tasks.map((task) => ({ ...task }));
  }

  inboxPath(): string {
    return PathUtils.join(this.root, "inbox");
  }

  uploadPath(task: YoudaoTask): string {
    this.validateRecord(task);
    return PathUtils.join(this.taskDirectory(task), task.uploadName);
  }

  async init(): Promise<void> {
    return this.serial(async () => this.initialize());
  }

  async create(source: Zotero.Item): Promise<YoudaoTask> {
    return this.serial(async () => {
      await this.initialize();
      if (!source?.isPDFAttachment() || source.deleted) {
        throw new Error("请先选择一个未删除的原文 PDF 附件。");
      }
      if (!source.parentID) {
        throw new Error("请先把原文 PDF 挂到一个文献条目下，再创建翻译任务。");
      }
      const parent = await Zotero.Items.getAsync(source.parentID);
      this.assertEditableParent(parent);
      const sourcePath = await source.getFilePathAsync();
      if (!sourcePath || !(await IOUtils.exists(sourcePath))) {
        throw new Error("原文 PDF 尚未下载到本机，请先在 Zotero 中打开它。");
      }
      await this.assertRegularFile(sourcePath);
      const id = this.newID();
      const originalName = (Zotero.File as any)
        .getValidFileName(PathUtils.filename(sourcePath).replace(/\.pdf$/i, ""))
        .slice(0, 100);
      const task: YoudaoTask = {
        id,
        libraryID: source.libraryID,
        sourceKey: source.key,
        parentKey: parent.key,
        sourceTitle: String(
          parent.getField("title") || source.getField("title"),
        ),
        createdAt: Date.now(),
        status: "pending",
        uploadName: `${id}_${originalName || "original"}.pdf`,
        uploadHash: await IOUtils.computeHexDigest(sourcePath, "sha256"),
      };
      await this.assertManagedDirectory(this.root);
      await this.ensureDirectory(this.taskDirectory(task), false);
      // Persist ownership and the expected bytes before making the staging copy.
      this.tasks.push(task);
      await this.persist();
      try {
        const destination = this.uploadPath(task);
        await IOUtils.copy(sourcePath, destination, { noOverwrite: true });
        await this.assertOwnedFile(task, task.uploadName, task.uploadHash);
      } catch (error) {
        task.status = "cancelled";
        task.error = `准备原文副本失败：${message(error)}`;
        await this.cleanupOwnedFiles(task);
        await this.persist();
        throw new Error(task.error || "准备原文副本失败。");
      }
      return { ...task };
    });
  }

  async cancel(id: string): Promise<void> {
    return this.serial(async () => {
      await this.initialize();
      const task = this.requireTask(id);
      // A recoverable completed import must not become an apparent cancellation.
      if (task.status === "importing") {
        await this.recoverImport(task);
      }
      if (task.status !== "complete") task.status = "cancelled";
      await this.persist();
      await this.cleanupOwnedFiles(task);
      await this.persist();
    });
  }

  async cleanupExpired(now = Date.now()): Promise<void> {
    return this.serial(async () => {
      await this.initialize();
      if (!Number.isFinite(now)) throw new Error("过期时间无效。");
      const before = JSON.stringify(this.tasks);
      for (const task of this.tasks) {
        if (!TERMINAL.has(task.status) && now - task.createdAt >= EXPIRY_MS) {
          if (task.status === "importing") await this.recoverImport(task);
          if (task.status !== "complete") {
            task.status = "expired";
            task.error = "翻译任务已超过 7 天；可重新创建任务。";
          }
          await this.persist();
        }
        if (TERMINAL.has(task.status)) {
          await this.cleanupOwnedFiles(task);
        }
      }
      if (before !== JSON.stringify(this.tasks)) await this.persist();
    });
  }

  async scanInbox(): Promise<YoudaoScanResult> {
    return this.serial(async () => {
      await this.initialize();
      const result: YoudaoScanResult = {
        imported: [],
        unmatched: [],
        errors: [],
      };
      for (const task of this.tasks) {
        if (task.status === "importing") {
          await this.recoverImport(task);
          if (
            (task.status as YoudaoTaskStatus) === "complete" &&
            task.resultKey
          ) {
            const attachment = await Zotero.Items.getByLibraryAndKeyAsync(
              task.libraryID,
              task.resultKey,
            );
            if (attachment)
              result.imported.push({ task: { ...task }, attachment });
          }
        }
      }
      await this.assertManagedDirectory(this.inboxPath());
      const paths = await IOUtils.getChildren(this.inboxPath());
      const seen = new Set<string>();
      const candidates = new Map<string, string[]>();
      for (const path of paths) {
        const name = PathUtils.filename(path);
        if (!/\.pdf$/i.test(name)) continue;
        try {
          await this.assertRegularFile(path);
        } catch (error) {
          result.errors.push(`${name}：${message(error)}`);
          continue;
        }
        const ids = Array.from(
          new Set(
            (name.match(/YD-[A-F0-9]{16}(?![A-F0-9])/gi) || []).map((id) =>
              id.toUpperCase(),
            ),
          ),
        );
        if (ids.length !== 1) {
          result.unmatched.push(path);
          continue;
        }
        const task = this.tasks.find((entry) => entry.id === ids[0]);
        if (task?.status === "complete") continue;
        if (!task || task.status !== "pending") {
          result.unmatched.push(path);
          continue;
        }
        const files = candidates.get(task.id) || [];
        files.push(path);
        candidates.set(task.id, files);
      }
      for (const [id, files] of candidates) {
        // Two downloaded variants bearing the same task ID are ambiguous.
        if (files.length !== 1) {
          result.unmatched.push(...files);
          continue;
        }
        const path = files[0];
        seen.add(path);
        let observed: { size: number; modified: number } | undefined;
        try {
          const stat = await this.stat(path);
          observed = stat;
          const previous = this.observations.get(path);
          if (
            !previous ||
            previous.size !== stat.size ||
            previous.modified !== stat.modified
          ) {
            this.observations.set(path, { ...stat, since: Date.now() });
            this.failedObservations.delete(path);
            continue;
          }
          const failed = this.failedObservations.get(path);
          if (
            failed &&
            failed.size === stat.size &&
            failed.modified === stat.modified
          ) {
            // Keep the error visible without copying/parsing a bad PDF every tick.
            // A changed file is retried; explicit manual imports bypass this cache.
            result.errors.push(`${PathUtils.filename(path)}：${failed.error}`);
            continue;
          }
          if (Date.now() - previous.since < STABLE_MS) continue;
          const task = this.requireTask(id);
          const attachment = await this.importFile(task, path, stat);
          this.observations.delete(path);
          this.failedObservations.delete(path);
          result.imported.push({ task: { ...task }, attachment });
        } catch (error) {
          const detail = message(error);
          if (observed) {
            this.failedObservations.set(path, { ...observed, error: detail });
          }
          result.errors.push(`${PathUtils.filename(path)}：${detail}`);
        }
      }
      for (const path of this.observations.keys()) {
        if (!seen.has(path)) this.observations.delete(path);
      }
      for (const path of this.failedObservations.keys()) {
        if (!seen.has(path)) this.failedObservations.delete(path);
      }
      return result;
    });
  }

  async importTranslation(id: string, path: string): Promise<Zotero.Item> {
    return this.serial(async () => {
      await this.initialize();
      const task = this.requireTask(id);
      if (task.status !== "pending") {
        throw new Error("该任务已完成、取消、过期或需要恢复，不能再次导入。");
      }
      await this.assertRegularFile(path);
      const before = await this.stat(path);
      await Zotero.Promise.delay(STABLE_MS);
      const after = await this.stat(path);
      if (before.size !== after.size || before.modified !== after.modified) {
        throw new Error("译文文件仍在变化，请等待下载完成后再试。");
      }
      return this.importFile(task, path, after);
    });
  }

  private serial<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.queue.then(operation, operation);
    this.queue = result.catch(() => undefined);
    return result;
  }

  private async initialize(): Promise<void> {
    if (this.initialized) return;
    await this.ensureDirectory(this.root, true);
    await this.ensureDirectory(PathUtils.join(this.root, "staging"), false);
    await this.ensureDirectory(this.inboxPath(), false);
    const path = PathUtils.join(this.root, "tasks.json");
    if (await IOUtils.exists(path)) {
      await this.assertRegularFile(path);
      const saved = await IOUtils.readJSON(path);
      if (saved?.version !== 1 || !Array.isArray(saved.tasks)) {
        throw new Error("翻译任务记录格式无效；已停止自动导入与清理。");
      }
      const ids = new Set<string>();
      for (const task of saved.tasks) {
        this.validateRecord(task);
        if (ids.has(task.id))
          throw new Error("翻译任务编号重复，已停止自动清理。");
        ids.add(task.id);
      }
      this.tasks = saved.tasks;
    }
    this.initialized = true;
    for (const task of this.tasks) {
      if (task.status === "importing") await this.recoverImport(task);
      if (TERMINAL.has(task.status)) await this.cleanupOwnedFiles(task);
    }
    await this.persist();
  }

  private newID(): string {
    let id: string;
    do {
      const uuid = (Components.classes as any)["@mozilla.org/uuid-generator;1"]
        .getService(Components.interfaces.nsIUUIDGenerator)
        .generateUUID()
        .toString();
      id = `YD-${uuid
        .replace(/[^a-f0-9]/gi, "")
        .slice(0, 16)
        .toUpperCase()}`;
    } while (this.tasks.some((task) => task.id === id));
    return id;
  }

  private taskDirectory(task: YoudaoTask): string {
    if (!TASK_ID.test(task.id)) throw new Error("翻译任务编号无效。");
    return PathUtils.join(this.root, "staging", task.id);
  }

  private requireTask(id: string): YoudaoTask {
    const task = this.tasks.find((entry) => entry.id === id);
    if (!task) throw new Error("找不到翻译任务。");
    return task;
  }

  private validateRecord(task: YoudaoTask): void {
    if (
      !task ||
      !TASK_ID.test(task.id) ||
      !Number.isInteger(task.libraryID) ||
      task.libraryID < 1 ||
      !/^[A-Z0-9]{8}$/.test(task.sourceKey) ||
      !/^[A-Z0-9]{8}$/.test(task.parentKey) ||
      typeof task.sourceTitle !== "string" ||
      !Number.isFinite(task.createdAt) ||
      task.createdAt <= 0 ||
      !["pending", "importing", "complete", "cancelled", "expired"].includes(
        task.status,
      ) ||
      !leafName(task.uploadName) ||
      !task.uploadName.startsWith(`${task.id}_`) ||
      !/\.pdf$/i.test(task.uploadName) ||
      !HASH.test(task.uploadHash) ||
      (task.importName !== undefined &&
        (!leafName(task.importName) ||
          task.importName !==
            `${task.id}_translated_${task.importHash}.pdf`)) ||
      (task.importHash !== undefined && !HASH.test(task.importHash))
    ) {
      throw new Error("翻译任务记录包含无效路径或字段；已停止自动清理。");
    }
  }

  private async persist(): Promise<void> {
    await this.assertManagedDirectory(this.root);
    const path = PathUtils.join(this.root, "tasks.json");
    const temporary = PathUtils.join(this.root, "tasks.json.tmp");
    for (const candidate of [path, temporary]) {
      if (await IOUtils.exists(candidate))
        await this.assertRegularFile(candidate);
    }
    await IOUtils.writeJSON(
      path,
      { version: 1, tasks: this.tasks },
      {
        tmpPath: temporary,
        flush: true,
      },
    );
  }

  /** Check every existing ancestor, including Windows directory junctions. */
  private assertNoLinks(path: string): void {
    let file: nsIFile | null = Zotero.File.pathToFile(
      PathUtils.normalize(path),
    );
    while (file) {
      if (file.exists()) {
        if (file.isSymlink()) {
          throw new Error("翻译任务路径不能包含符号链接或目录联接。");
        }
        // nsIFile.target resolves Windows reparse-point targets as well.
        const target = file.target;
        if (target && !samePath(target, file.path)) {
          throw new Error("翻译任务路径不能重定向到其他目录。");
        }
      }
      file = file.parent;
    }
  }

  private async ensureDirectory(path: string, createAncestors: boolean) {
    this.assertNoLinks(path);
    await IOUtils.makeDirectory(path, {
      createAncestors,
      ignoreExisting: true,
    });
    await this.assertManagedDirectory(path);
  }

  private async assertManagedDirectory(path: string): Promise<void> {
    const relative = Zotero.File.pathToFile(this.root);
    const candidate = Zotero.File.pathToFile(path);
    if (!samePath(this.root, path) && !relative.contains(candidate)) {
      throw new Error("拒绝访问翻译任务目录之外的路径。");
    }
    this.assertNoLinks(path);
    if ((await IOUtils.stat(path)).type !== "directory") {
      throw new Error("翻译任务目录不存在或不是普通目录。");
    }
  }

  private async assertRegularFile(path: string): Promise<void> {
    if (!PathUtils.isAbsolute(path))
      throw new Error("文件路径必须为绝对路径。");
    this.assertNoLinks(path);
    if ((await IOUtils.stat(path)).type !== "regular") {
      throw new Error("请选择本机上的普通 PDF 文件。");
    }
  }

  private async stat(path: string) {
    await this.assertRegularFile(path);
    const stat = await IOUtils.stat(path);
    return { size: stat.size || 0, modified: stat.lastModified || 0 };
  }

  private assertEditableParent(
    parent: Zotero.Item | false | undefined,
  ): asserts parent is Zotero.Item {
    if (
      !parent ||
      parent.deleted ||
      !parent.isRegularItem() ||
      !parent.isEditable()
    ) {
      throw new Error(
        "原文所属文献已删除、移动或不可编辑，请检查后重新创建任务。",
      );
    }
    const library = Zotero.Libraries.get(parent.libraryID);
    if (!library || !library.filesEditable) {
      throw new Error("此文献库不允许添加文件附件。");
    }
  }

  private async parentFor(task: YoudaoTask): Promise<Zotero.Item> {
    const parent = await Zotero.Items.getByLibraryAndKeyAsync(
      task.libraryID,
      task.parentKey,
    );
    this.assertEditableParent(parent);
    const source = await Zotero.Items.getByLibraryAndKeyAsync(
      task.libraryID,
      task.sourceKey,
    );
    if (!source || source.deleted || source.parentID !== parent.id) {
      throw new Error("原文附件已删除或不再属于原文献，请重新创建翻译任务。");
    }
    return parent;
  }

  private async validatePDF(path: string): Promise<void> {
    const bytes = await IOUtils.read(path);
    const asASCII = (data: Uint8Array) =>
      Array.from(data, (byte) => String.fromCharCode(byte)).join("");
    if (
      bytes.length < 20 ||
      !asASCII(bytes.subarray(0, 1024)).includes("%PDF-") ||
      !asASCII(bytes.subarray(Math.max(0, bytes.length - 2048))).includes(
        "%%EOF",
      )
    ) {
      throw new Error("译文不是完整 PDF，可能仍在下载；请下载完成后再试。");
    }
    // Zotero 10.0.6's public getFullText accepts only an existing attachment.
    // Use the same queued PDF worker action to validate bytes BEFORE importing.
    const worker = (Zotero as any).PDFWorker;
    if (!worker?._enqueue || !worker?._query) {
      throw new Error("当前 Zotero 无法校验译文 PDF，已停止导入。");
    }
    const buf = new Uint8Array(bytes).buffer;
    let parsed: { totalPages: number };
    try {
      parsed = await worker._enqueue(
        () => worker._query("pdf.getFulltext", { buf, maxPages: null }, [buf]),
        false,
      );
    } catch {
      throw new Error(
        "译文 PDF 无法解析或需要密码，已保留下载文件和原文副本。",
      );
    }
    if (!Number.isFinite(parsed?.totalPages) || parsed.totalPages < 1) {
      throw new Error("译文 PDF 没有可读取的页面。");
    }
  }

  private async importFile(
    task: YoudaoTask,
    path: string,
    observed: { size: number; modified: number },
  ): Promise<Zotero.Item> {
    if (task.status !== "pending") throw new Error("任务不能重复导入。");
    if (!/\.pdf$/i.test(path)) throw new Error("请选择下载完成的 PDF 文件。");
    const parent = await this.parentFor(task);
    let imported: Zotero.Item | undefined;
    try {
      await this.assertRegularFile(path);
      const before = await this.stat(path);
      if (
        before.size !== observed.size ||
        before.modified !== observed.modified
      ) {
        throw new Error("译文仍在下载，请稍后再试。");
      }
      const hash = await IOUtils.computeHexDigest(path, "sha256");
      if (hash === task.uploadHash) {
        throw new Error("选中的文件与原文完全相同，请选择有道下载的译文 PDF。");
      }
      await this.assertManagedDirectory(this.taskDirectory(task));
      // Clear a previously failed snapshot without touching the upload copy.
      await this.removeSnapshot(task);
      task.importHash = hash;
      task.importName = `${task.id}_translated_${hash}.pdf`;
      await this.persist();
      const snapshot = PathUtils.join(
        this.taskDirectory(task),
        task.importName,
      );
      await IOUtils.copy(path, snapshot, { noOverwrite: true });
      const after = await this.stat(path);
      if (after.size !== before.size || after.modified !== before.modified) {
        throw new Error("译文在复制过程中发生变化，请等待下载完成。");
      }
      await this.assertOwnedFile(task, task.importName, hash);
      await this.validatePDF(snapshot);
      await this.parentFor(task);
      task.status = "importing";
      delete task.error;
      await this.persist();
      // This operation commits both the attachment record and exact filename.
      // The filename+hash allow recovery if the process stops before URL marking.
      imported = await Zotero.Attachments.importFromFile({
        file: snapshot,
        parentItemID: parent.id,
        title: `ch - ${task.sourceTitle}`,
        contentType: "application/pdf",
        fileBaseName: task.importName.replace(/\.pdf$/, ""),
      });
      task.resultKey = imported.key;
      imported.setField("url", `${MARKER}${task.id}:${hash}`);
      await imported.saveTx();
      await this.finishImport(task, imported);
      return imported;
    } catch (error) {
      task.error = message(error);
      if (imported) {
        // A library write succeeded. Never retry blindly if later steps failed.
        task.status = "importing";
        task.resultKey = imported.key;
      } else if (task.status === "importing") {
        const recovered = await this.findImported(task);
        if (recovered) {
          await this.finishImport(task, recovered);
          return recovered;
        }
        task.status = "pending";
      }
      await this.persist();
      if (task.status === "pending") {
        try {
          await this.removeSnapshot(task);
          await this.persist();
        } catch {
          task.cleanupPending = true;
          await this.persist();
        }
      }
      throw new Error(task.error || message(error));
    }
  }

  private async findImported(
    task: YoudaoTask,
  ): Promise<Zotero.Item | undefined> {
    if (!task.importHash || !task.importName) return undefined;
    const parent = await Zotero.Items.getByLibraryAndKeyAsync(
      task.libraryID,
      task.parentKey,
    );
    if (!parent || parent.deleted || !parent.isRegularItem()) return undefined;
    const children = await Zotero.Items.getAsync(parent.getAttachments());
    const matches: Zotero.Item[] = [];
    for (const child of children) {
      if (!child.isPDFAttachment() || child.deleted) continue;
      const marked =
        child.key === task.resultKey ||
        child.getField("url") === `${MARKER}${task.id}:${task.importHash}` ||
        child.attachmentFilename === task.importName;
      if (!marked) continue;
      const path = await child.getFilePathAsync();
      if (
        path &&
        (await IOUtils.exists(path)) &&
        (await IOUtils.computeHexDigest(path, "sha256")) === task.importHash
      ) {
        matches.push(child);
      }
    }
    if (matches.length > 1) {
      throw new Error("发现多个可能的译文附件；请检查文献，已停止自动导入。");
    }
    return matches[0];
  }

  private async recoverImport(task: YoudaoTask): Promise<void> {
    try {
      const attachment = await this.findImported(task);
      if (attachment) {
        await this.finishImport(task, attachment);
      } else {
        task.error =
          "上次导入中断，无法确认结果；请检查文献附件后取消并重新创建任务。";
      }
    } catch (error) {
      task.error = `恢复导入失败：${message(error)}`;
    }
  }

  private async finishImport(task: YoudaoTask, attachment: Zotero.Item) {
    const stored = await attachment.getFilePathAsync();
    if (
      !stored ||
      !(await IOUtils.exists(stored)) ||
      (await IOUtils.computeHexDigest(stored, "sha256")) !== task.importHash
    ) {
      throw new Error("尚未确认译文已完整保存到 Zotero，原文副本已保留。");
    }
    task.resultKey = attachment.key;
    task.status = "complete";
    delete task.error;
    await this.persist();
    await this.cleanupOwnedFiles(task);
    await this.persist();
  }

  private async assertOwnedFile(task: YoudaoTask, name: string, hash: string) {
    this.validateRecord(task);
    if (!leafName(name) || !HASH.test(hash)) throw new Error("副本记录无效。");
    await this.assertManagedDirectory(this.taskDirectory(task));
    const path = PathUtils.join(this.taskDirectory(task), name);
    await this.assertRegularFile(path);
    if ((await IOUtils.computeHexDigest(path, "sha256")) !== hash) {
      throw new Error("临时副本已被修改；为避免误删，已保留该文件。");
    }
  }

  private async removeOwnedFile(task: YoudaoTask, name: string, hash: string) {
    const path = PathUtils.join(this.taskDirectory(task), name);
    // Validate parent ancestry even when a link targets a missing file.
    this.assertNoLinks(this.taskDirectory(task));
    if (!(await IOUtils.exists(path))) return;
    await this.assertOwnedFile(task, name, hash);
    await IOUtils.remove(path, { recursive: false, ignoreAbsent: false });
  }

  private async removeSnapshot(task: YoudaoTask) {
    if (task.importName && task.importHash) {
      await this.removeOwnedFile(task, task.importName, task.importHash);
      delete task.importName;
      delete task.importHash;
    }
  }

  private async cleanupOwnedFiles(task: YoudaoTask): Promise<void> {
    let failure = "";
    for (const [name, hash] of [
      [task.uploadName, task.uploadHash],
      [task.importName, task.importHash],
    ]) {
      if (!name || !hash) continue;
      try {
        await this.removeOwnedFile(task, name, hash);
      } catch (error) {
        failure ||= message(error);
      }
    }
    const directory = this.taskDirectory(task);
    try {
      this.assertNoLinks(directory);
      if (await IOUtils.exists(directory)) {
        await this.assertManagedDirectory(directory);
        if ((await IOUtils.getChildren(directory)).length === 0) {
          await IOUtils.remove(directory, { recursive: false });
        }
      }
    } catch (error) {
      failure ||= message(error);
    }
    task.cleanupPending = !!failure;
    if (failure) task.error = `自动清理未完成：${failure}`;
    else if (task.error?.startsWith("自动清理未完成：")) delete task.error;
  }
}
