import { assert } from "chai";

const delay = (ms: number) => Zotero.Promise.delay(ms);
let runIndex = 0;

function isolatedPaths() {
  const dataDir = String(Zotero.DataDirectory.dir);
  assert.include(
    dataDir.replaceAll("\\", "/"),
    "/.scaffold/test/data",
    "refuse to modify any ordinary library",
  );
  const fixtureDir = String(Zotero.Prefs.get("pdfPairTest.fixtureDir"));
  assert.isTrue(
    fixtureDir.replaceAll("\\", "/").endsWith("/test/fixtures"),
    "only generated test PDFs may be imported",
  );
  return { dataDir, fixtureDir: fixtureDir.replaceAll("/", "\\") };
}

async function newStore() {
  const { dataDir, fixtureDir } = isolatedPaths();
  const root = PathUtils.join(
    dataDir,
    `youdao-test-${Date.now()}-${++runIndex}`,
  );
  const store = (Zotero as any).ZoteroPDFPair.api.youdao.createStore(root);
  await store.init();
  return { store, fixtureDir, root };
}

async function originalFixture(fixtureDir: string) {
  isolatedPaths();
  const parent = new Zotero.Item("journalArticle");
  parent.setField("title", `Youdao isolated translation fixture ${++runIndex}`);
  await parent.saveTx();
  const source = await Zotero.Attachments.importFromFile({
    file: PathUtils.join(fixtureDir, "original.pdf"),
    parentItemID: parent.id,
  });
  source.setField("title", "Full Text PDF");
  await source.saveTx();
  const path = await source.getFilePathAsync();
  assert.isString(path);
  const bytes = Array.from(await IOUtils.read(path as string));
  return { parent, source, path: path as string, bytes };
}

async function assertOriginalUnchanged(original: {
  path: string;
  bytes: number[];
}) {
  assert.isTrue(
    await IOUtils.exists(original.path),
    "original remains on disk",
  );
  assert.deepEqual(
    Array.from(await IOUtils.read(original.path)),
    original.bytes,
    "original PDF bytes remain untouched",
  );
}

async function rejects(operation: () => Promise<unknown>, label: string) {
  let rejected = false;
  try {
    await operation();
  } catch {
    rejected = true;
  }
  assert.isTrue(rejected, label);
}

async function settledScan(store: any) {
  const first = await store.scanInbox();
  assert.isEmpty(
    first.imported,
    "a newly observed download must settle before automatic import",
  );
  await delay(1200);
  const second = await store.scanInbox();
  return {
    imported: [...first.imported, ...second.imported],
    unmatched: [...first.unmatched, ...second.unmatched],
    errors: [...first.errors, ...second.errors],
  };
}

async function waitFor(check: () => unknown, label: string, timeout = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (check()) return;
    await delay(100);
  }
  throw new Error(`Timed out: ${label}`);
}

describe("Youdao translation handoff in isolated Zotero storage", function () {
  this.timeout(90000);

  it("imports a stable numbered download once and removes only its upload copy", async function () {
    const { store, fixtureDir } = await newStore();
    const original = await originalFixture(fixtureDir);
    const task = await store.create(original.source);
    assert.match(task.id, /^YD-[a-f0-9]+$/i);
    const upload = await store.uploadPath(task);
    assert.notEqual(upload, original.path);
    assert.isTrue(await IOUtils.exists(upload), "upload copy was prepared");
    await assertOriginalUnchanged(original);

    const downloaded = PathUtils.join(
      await store.inboxPath(),
      `ch-${task.id}.pdf`,
    );
    await IOUtils.copy(
      PathUtils.join(fixtureDir, "translation.pdf"),
      downloaded,
    );
    const unknown = PathUtils.join(await store.inboxPath(), "unmatched.pdf");
    await IOUtils.copy(PathUtils.join(fixtureDir, "translation.pdf"), unknown);
    const scan = await settledScan(store);
    assert.lengthOf(scan.imported, 1, JSON.stringify(scan.errors));
    const attachment = scan.imported[0].attachment;
    assert.equal(attachment.parentID, original.parent.id);
    assert.equal(attachment.libraryID, original.source.libraryID);
    assert.match(String(attachment.getField("title")), /^ch\s*-/i);
    assert.isTrue(await attachment.fileExists(), "imported PDF is available");
    assert.isFalse(
      await IOUtils.exists(upload),
      "completed upload copy removed",
    );
    assert.isTrue(
      await IOUtils.exists(downloaded),
      "user's downloaded translation is preserved",
    );
    await assertOriginalUnchanged(original);
    const completed = (await store.list()).find(
      (item: any) => item.id === task.id,
    );
    assert.equal(completed.status, "complete");
    assert.equal(completed.resultKey, attachment.key);
    assert.isTrue(
      scan.unmatched.some((path: string) => path.endsWith("unmatched.pdf")),
      "unidentified download waits for explicit selection",
    );
    assert.isEmpty(
      (await store.scanInbox()).imported,
      "repeat scan is idempotent",
    );
    assert.lengthOf(original.parent.getAttachments(), 2);
  });

  it("accepts an explicitly selected renamed PDF and rejects cancelled tasks", async function () {
    const { store, fixtureDir } = await newStore();
    const original = await originalFixture(fixtureDir);
    const task = await store.create(original.source);
    const upload = await store.uploadPath(task);
    const renamed = PathUtils.join(
      await store.inboxPath(),
      "renamed-result.pdf",
    );
    await IOUtils.copy(PathUtils.join(fixtureDir, "translation.pdf"), renamed);
    const result = await store.importTranslation(task.id, renamed);
    assert.equal(result.parentID, original.parent.id);
    assert.isFalse(await IOUtils.exists(upload));
    assert.isTrue(await IOUtils.exists(renamed));
    await assertOriginalUnchanged(original);

    const otherOriginal = await originalFixture(fixtureDir);
    const cancelled = await store.create(otherOriginal.source);
    const cancelledUpload = await store.uploadPath(cancelled);
    await store.cancel(cancelled.id);
    assert.isFalse(await IOUtils.exists(cancelledUpload));
    assert.equal(
      (await store.list()).find((item: any) => item.id === cancelled.id).status,
      "cancelled",
    );
    await rejects(
      () => store.importTranslation(cancelled.id, renamed),
      "a cancelled task cannot import a translation",
    );
    assert.lengthOf(otherOriginal.parent.getAttachments(), 1);
    await assertOriginalUnchanged(otherOriginal);
  });

  it("expires old copies while preserving originals, task records and changed files", async function () {
    const { store, fixtureDir } = await newStore();
    const original = await originalFixture(fixtureDir);
    const task = await store.create(original.source);
    const upload = await store.uploadPath(task);
    const modifiedOriginal = await originalFixture(fixtureDir);
    const modifiedTask = await store.create(modifiedOriginal.source);
    const modifiedUpload = await store.uploadPath(modifiedTask);
    await IOUtils.writeUTF8(
      modifiedUpload,
      "A file changed after task creation",
    );
    await store.cleanupExpired(Date.now() + 8 * 24 * 60 * 60 * 1000);
    assert.isFalse(await IOUtils.exists(upload), "expired upload copy removed");
    const tasks = await store.list();
    assert.equal(
      tasks.find((item: any) => item.id === task.id).status,
      "expired",
    );
    assert.isOk(tasks.find((item: any) => item.id === modifiedTask.id));
    assert.isTrue(
      await IOUtils.exists(modifiedUpload),
      "cleanup must not delete a file whose content no longer matches the copy",
    );
    assert.equal(
      await IOUtils.readUTF8(modifiedUpload),
      "A file changed after task creation",
    );
    await assertOriginalUnchanged(original);
    await assertOriginalUnchanged(modifiedOriginal);
  });

  it("keeps upload copies when downloads are partial, malformed, or their parent is trashed", async function () {
    const { store, fixtureDir, root } = await newStore();
    const original = await originalFixture(fixtureDir);
    const task = await store.create(original.source);
    const upload = await store.uploadPath(task);
    const partial = PathUtils.join(
      await store.inboxPath(),
      `${task.id}.pdf.part`,
    );
    await IOUtils.copy(PathUtils.join(fixtureDir, "translation.pdf"), partial);
    const invalid = PathUtils.join(
      await store.inboxPath(),
      `ch-${task.id}.pdf`,
    );
    await IOUtils.writeUTF8(invalid, "%PDF-1.7\nnot a real PDF\n%%EOF\n");
    const badScan = await settledScan(store);
    assert.isEmpty(
      badScan.imported,
      "unfinished and malformed PDFs are not imported",
    );
    assert.isTrue(
      await IOUtils.exists(upload),
      "failed import retains upload copy",
    );
    assert.lengthOf(original.parent.getAttachments(), 1);
    const metadataPath = PathUtils.join(root, "tasks.json");
    const failedMetadataTime = (await IOUtils.stat(metadataPath)).lastModified;
    await delay(100);
    const repeatedFailure = await store.scanInbox();
    assert.isEmpty(repeatedFailure.imported);
    assert.isNotEmpty(repeatedFailure.errors, "download error remains visible");
    assert.equal(
      (await IOUtils.stat(metadataPath)).lastModified,
      failedMetadataTime,
      "an unchanged failed download must not rewrite task metadata on every poll",
    );
    await rejects(
      () => store.importTranslation(task.id, invalid),
      "manual selection must also validate a real PDF",
    );
    await assertOriginalUnchanged(original);
    await IOUtils.write(
      invalid,
      await IOUtils.read(PathUtils.join(fixtureDir, "translation.pdf")),
    );
    const retry = await settledScan(store);
    assert.lengthOf(
      retry.imported,
      1,
      "a repaired download retries successfully",
    );
    assert.isFalse(await IOUtils.exists(upload));
    await assertOriginalUnchanged(original);

    const trashedOriginal = await originalFixture(fixtureDir);
    const trashedTask = await store.create(trashedOriginal.source);
    const trashedUpload = await store.uploadPath(trashedTask);
    trashedOriginal.parent.deleted = true;
    await trashedOriginal.parent.saveTx();
    const translated = PathUtils.join(
      await store.inboxPath(),
      `ch-${trashedTask.id}.pdf`,
    );
    await IOUtils.copy(
      PathUtils.join(fixtureDir, "translation.pdf"),
      translated,
    );
    assert.isEmpty((await settledScan(store)).imported);
    assert.isTrue(
      await IOUtils.exists(trashedUpload),
      "missing destination must retain upload copy for recovery",
    );
    assert.lengthOf(trashedOriginal.parent.getAttachments(), 1);
    await assertOriginalUnchanged(trashedOriginal);
  });

  it("prepares through the real task window and automatically opens the imported PDF pair", async function () {
    const { store, fixtureDir } = await newStore();
    const original = await originalFixture(fixtureDir);
    const api = (Zotero as any).ZoteroPDFPair.api.youdao;
    const factory = (Zotero as any).ZoteroPDFPair.api.splitView;
    const main = Zotero.getMainWindow() as any;
    assert.isTrue(api.alive, "packaged integration started successfully");
    assert.isFalse(
      Boolean(api.dialog?.window && !api.dialog.window.closed),
      "this isolated test owns its task window",
    );
    const timerWasActive = api.timer !== undefined;
    const timerWindow = api.timerWindow;
    if (timerWasActive) timerWindow.clearInterval(api.timer);
    api.timer = undefined;
    await api.pollWork;
    await api.actionWork;

    const saved = {
      store: api.store,
      message: api.message,
      unmatched: api.unmatched,
      focusedTask: api.focusedTask,
      cleanupCheckedAt: api.cleanupCheckedAt,
    };
    const launchURL = Zotero.launchURL;
    const copyText = Zotero.Utilities.Internal.copyTextToClipboard;
    const launched: string[] = [];
    const copied: string[] = [];
    let taskWindow: Window | undefined;
    let step = "configure isolated UI task store";
    try {
      api.store = store;
      api.message = "";
      api.unmatched = [];
      api.focusedTask = undefined;
      api.cleanupCheckedAt = Date.now();
      (Zotero as any).launchURL = (url: unknown) => launched.push(String(url));
      (Zotero.Utilities.Internal as any).copyTextToClipboard = (
        text: unknown,
      ) => copied.push(String(text));

      step = "open task window and prepare original";
      taskWindow = await api.showManager();
      assert.isOk(taskWindow?.document.getElementById("pdf-pair-youdao"));
      await api.prepare(original.source.id);
      const tasks = await store.list();
      assert.lengthOf(tasks, 1, String(api.message));
      const task = tasks[0];
      const upload = await store.uploadPath(task);
      assert.equal(task.status, "pending");
      assert.isTrue(await IOUtils.exists(upload));
      assert.deepEqual(launched, ["https://fanyi.youdao.com/"]);
      assert.equal(copied[0], upload, "upload path handed to clipboard API");
      const doc = taskWindow!.document;
      const card = doc.querySelector(`[data-task-id="${task.id}"]`);
      assert.isOk(card, "prepared task is shown in the manager");
      const copyButton = card!.querySelector(
        '[data-action="copy-source"]',
      ) as HTMLButtonElement;
      assert.isOk(copyButton);
      assert.isFalse(copyButton.disabled);
      copyButton.click();
      await waitFor(
        () => copied.length === 2,
        "copy button updates the clipboard API",
      );
      assert.equal(
        copied[1],
        upload,
        "task button copies the same upload path",
      );
      await assertOriginalUnchanged(original);

      step = "download translation to the displayed inbox";
      const displayedInbox = doc.querySelector("input") as HTMLInputElement;
      assert.equal(displayedInbox.value, await store.inboxPath());
      const downloaded = PathUtils.join(
        displayedInbox.value,
        `ch-${task.id}.pdf`,
      );
      await IOUtils.copy(
        PathUtils.join(fixtureDir, "translation.pdf"),
        downloaded,
      );
      await api.poll();
      assert.equal(store.list()[0].status, "pending");
      assert.isTrue(await IOUtils.exists(upload));
      await delay(1200);

      step = "scan through the task window and open a comparison automatically";
      const scanButton = doc.querySelector(
        '[data-action="scan"]',
      ) as HTMLButtonElement;
      assert.isOk(scanButton);
      scanButton.click();
      await waitFor(() => api.pollWork, "scan button starts a poll");
      const polling = api.pollWork;
      assert.isOk(polling, "scan button starts a poll");
      await polling;
      const completed = store.list()[0];
      assert.equal(completed.status, "complete", String(api.message));
      const translated = await Zotero.Items.getByLibraryAndKeyAsync(
        completed.libraryID,
        completed.resultKey,
      );
      assert.isOk(translated);
      assert.equal(translated.parentID, original.parent.id);
      const pairedState = () =>
        [...factory.stateMap.values()].find(
          (state: any) =>
            state.leftItemID === original.source.id &&
            state.rightItemID === translated.id,
        ) as any;
      await waitFor(
        () => {
          const state = pairedState();
          return (
            state &&
            factory.getViewerContainerFromBrowser(state.leftBrowser) &&
            factory.getViewerContainerFromBrowser(state.rightBrowser)
          );
        },
        `automatic pair contains both PDF viewers: ${String(api.message)}`,
      );
      assert.isOk(pairedState().controls, "comparison controls are visible");
      assert.isFalse(
        await IOUtils.exists(upload),
        "successful UI task cleans its copy",
      );
      assert.isTrue(await IOUtils.exists(downloaded));
      assert.isTrue(await translated.fileExists());
      await assertOriginalUnchanged(original);
      const completedCard = doc.querySelector(`[data-task-id="${task.id}"]`);
      assert.isOk(completedCard!.querySelector('[data-action="open-pair"]'));
      assert.isNull(
        completedCard!.querySelector('[data-action="copy-source"]'),
      );
      assert.lengthOf(original.parent.getAttachments(), 2);
    } catch (error) {
      throw new Error(
        `Youdao UI step '${step}': ${String(error)}; ${String(api.message)}`,
      );
    } finally {
      await api.pollWork;
      await api.actionWork;
      Zotero.launchURL = launchURL;
      Zotero.Utilities.Internal.copyTextToClipboard = copyText;
      taskWindow?.close();
      api.dialog = undefined;
      const ownedTabs = new Set<string>();
      for (const state of factory.stateMap.values() as Iterable<any>) {
        if (state.leftItemID === original.source.id) ownedTabs.add(state.tabID);
      }
      for (const reader of (Zotero.Reader as any)._readers || []) {
        if (reader.itemID === original.source.id && reader.tabID)
          ownedTabs.add(reader.tabID);
      }
      for (const tabID of ownedTabs) main.Zotero_Tabs.close(tabID);
      Object.assign(api, saved);
      if (timerWasActive)
        api.timer = timerWindow.setInterval(() => void api.poll(), 3000);
      await waitFor(
        () => [...ownedTabs].every((id) => !factory.stateMap.has(id)),
        "UI test comparison resources close",
      );
    }
  });
});
