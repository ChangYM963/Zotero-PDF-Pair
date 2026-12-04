import { assert } from "chai";

const delay = (ms: number) => Zotero.Promise.delay(ms);
async function until(check: () => unknown, label: string, timeout = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (check()) return;
    await delay(50);
  }
  throw new Error(`Timed out: ${label}`);
}

describe("PDF attachment picker on Zotero 10.0.6", function () {
  this.timeout(60000);

  it("finds child and standalone PDFs by attachment and parent metadata", async function () {
    const dataDir = String(Zotero.DataDirectory.dir).replaceAll("\\", "/");
    assert.include(
      dataDir,
      "/.scaffold/test/data",
      "refuse to modify any ordinary library",
    );
    const fixtureDir = String(Zotero.Prefs.get("pdfPairTest.fixtureDir"));
    assert.isTrue(
      fixtureDir.replaceAll("\\", "/").endsWith("/test/fixtures"),
      "only generated test fixtures",
    );

    const parent = new Zotero.Item("journalArticle");
    parent.setField("title", "Attachment picker parent metadata fixture");
    parent.setField("date", "2024-03-12");
    parent.setCreators([
      {
        firstName: "Picker",
        lastName: "AttachmentAuthor",
        creatorType: "author",
      },
    ]);
    await parent.saveTx();
    const importPDF = (filename: string, parentItemID?: number) =>
      Zotero.Attachments.importFromFile({
        file: `${fixtureDir}/${filename}`.replaceAll("/", "\\"),
        ...(parentItemID ? { parentItemID } : { libraryID: parent.libraryID }),
      });
    const original = await importPDF("original.pdf", parent.id);
    original.setField("title", "Full Text PDF");
    await original.saveTx();
    const translation = await importPDF("translation.pdf", parent.id);
    translation.setField(
      "title",
      "ch - \u4e2d\u6587\u8bd1\u6587-\u9644\u4ef6\u68c0\u7d22\u56de\u5f52",
    );
    await translation.saveTx();
    const standalone = await importPDF("original.pdf");
    standalone.setField("title", "Standalone picker regression PDF");
    await standalone.saveTx();
    const deletedChild = await importPDF("original.pdf", parent.id);
    deletedChild.setField("title", "Deleted child picker regression PDF");
    deletedChild.deleted = true;
    await deletedChild.saveTx();
    const deletedParent = new Zotero.Item("journalArticle");
    deletedParent.setField("title", "Deleted parent picker regression fixture");
    await deletedParent.saveTx();
    const childOfDeletedParent = await importPDF(
      "original.pdf",
      deletedParent.id,
    );
    childOfDeletedParent.setField("title", "Hidden inherited trash picker PDF");
    await childOfDeletedParent.saveTx();
    deletedParent.deleted = true;
    await deletedParent.saveTx();

    const factory = (Zotero as any).ZoteroPDFPair.api.splitView;
    const win = Zotero.getMainWindow();
    let prompt: HTMLElement | null = null;
    let input: HTMLInputElement | null = null;
    let pending: Promise<Zotero.Item | null> | null = null;
    let step = "open picker";
    const selection = () =>
      Promise.race([
        pending as Promise<Zotero.Item | null>,
        delay(3000).then(() => {
          throw new Error(
            "Picker did not resolve after selection or cancellation",
          );
        }),
      ]);
    const rows = () =>
      Array.from(
        prompt!.querySelectorAll<HTMLElement>(".command[data-item-id]"),
      );
    const ids = () => rows().map((row) => Number(row.dataset.itemId));
    const rowFor = (id: number) =>
      prompt!.querySelector<HTMLElement>(`.command[data-item-id="${id}"]`);
    const search = (text: string) => {
      input!.value = text;
      input!.dispatchEvent(new (win as any).Event("input", { bubbles: true }));
    };
    const press = (key: string) => {
      for (const type of ["keydown", "keyup"]) {
        input!.dispatchEvent(
          new (win as any).KeyboardEvent(type, {
            key,
            code: key,
            bubbles: true,
            cancelable: true,
          }),
        );
      }
    };
    const open = async () => {
      pending = factory.showItemPrompt(
        parent.libraryID,
        undefined,
        original.id,
      );
      await until(() => {
        prompt = win.document.querySelector<HTMLElement>(
          '[data-pdf-pair-picker="true"]',
        );
        return prompt && prompt.dataset.loading === "false";
      }, "picker candidate load");
      input = prompt!.querySelector<HTMLInputElement>("input");
      assert.isOk(input, "picker search input exists");
    };

    try {
      await open();
      assert.equal(
        ids()[0],
        translation.id,
        "sibling translation is offered first",
      );
      assert.equal(
        ids()[1],
        original.id,
        "current PDF remains an available choice",
      );
      assert.include(ids(), standalone.id, "standalone PDF is selectable");
      assert.notInclude(
        ids(),
        deletedChild.id,
        "trashed attachment is excluded",
      );
      assert.notInclude(
        ids(),
        childOfDeletedParent.id,
        "attachments of trashed parent items are excluded",
      );

      step = "attachment title and filename queries";
      search("ch -");
      assert.include(
        ids(),
        translation.id,
        "unopened child matches attachment title",
      );
      assert.notInclude(ids(), original.id);
      search("\u4e2d\u6587\u8bd1\u6587-\u9644\u4ef6\u68c0\u7d22\u56de\u5f52");
      assert.deepEqual(
        ids(),
        [translation.id],
        "Chinese attachment title is searchable",
      );
      search("translation.pdf");
      assert.include(
        ids(),
        translation.id,
        "filename matches despite different title",
      );
      assert.notInclude(ids(), original.id);

      step = "parent metadata queries";
      search("Attachment picker parent metadata fixture");
      assert.includeMembers(ids(), [original.id, translation.id]);
      assert.notInclude(ids(), standalone.id);
      search("AttachmentAuthor");
      assert.includeMembers(ids(), [original.id, translation.id]);
      search("2024");
      assert.includeMembers(ids(), [original.id, translation.id]);

      step = "standalone and missing queries";
      search("Standalone picker regression");
      assert.deepEqual(ids(), [standalone.id]);
      search("no-such-pdf-picker-unique-regression-query");
      assert.isEmpty(ids(), "no match does not leave stale selectable rows");

      step = "Chinese input method confirmation does not select a PDF";
      search("no-such-pdf-picker-unique-regression-query");
      input!.dispatchEvent(
        new (win as any).CompositionEvent("compositionstart", {
          bubbles: true,
        }),
      );
      // No results while composing: arrow navigation must not enter the toolkit handler.
      input!.dispatchEvent(
        new (win as any).KeyboardEvent("keydown", {
          key: "ArrowDown",
          isComposing: true,
          bubbles: true,
        }),
      );
      input!.dispatchEvent(
        new (win as any).KeyboardEvent("keyup", {
          key: "ArrowDown",
          isComposing: true,
          bubbles: true,
        }),
      );
      search("\u4e2d\u6587\u8bd1\u6587-\u9644\u4ef6\u68c0\u7d22\u56de\u5f52");
      input!.dispatchEvent(
        new (win as any).KeyboardEvent("keydown", {
          key: "Enter",
          isComposing: true,
          bubbles: true,
        }),
      );
      input!.dispatchEvent(
        new (win as any).CompositionEvent("compositionend", { bubbles: true }),
      );
      input!.dispatchEvent(
        new (win as any).KeyboardEvent("keyup", {
          key: "Enter",
          isComposing: false,
          bubbles: true,
        }),
      );
      assert.equal(
        prompt!.getAttribute("data-pdf-pair-picker"),
        "true",
        "IME confirmation keeps picker open",
      );
      assert.equal(ids()[0], translation.id);

      step = "clear query and cancel";
      press("Escape");
      assert.equal(input!.value, "", "first Escape clears the search");
      assert.equal(
        ids()[0],
        translation.id,
        "clearing restores current siblings",
      );
      assert.equal(
        prompt!.getAttribute("data-pdf-pair-picker"),
        "true",
        "first Escape keeps the picker open",
      );
      press("Escape");
      assert.isNull(await selection(), "second Escape cancels selection");
      pending = null;

      step = "reopen and select exact child attachment";
      await open();
      search("\u4e2d\u6587\u8bd1\u6587-\u9644\u4ef6\u68c0\u7d22\u56de\u5f52");
      const result = rowFor(translation.id);
      assert.isOk(result);
      result!.click();
      assert.equal((await selection())?.id, translation.id);
      pending = null;

      step = "reopen and select standalone with keyboard";
      await open();
      search("Standalone picker regression");
      press("Enter");
      assert.equal((await selection())?.id, standalone.id);
      pending = null;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`PDF picker step '${step}': ${message}`);
    } finally {
      if (pending && input && prompt?.getAttribute("data-pdf-pair-picker")) {
        search("");
        press("Escape");
        await Promise.race([pending, delay(1000)]);
      }
    }
  });
});
