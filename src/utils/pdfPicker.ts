export interface PDFChoice {
  item: Zotero.Item;
  title: string;
  filename: string;
  parentTitle: string;
  description: string;
  sameParent: boolean;
  isCurrent: boolean;
  searchText: string;
}

function normalize(text: string): string {
  return text.normalize("NFKC").toLocaleLowerCase();
}

/** Load actual PDF attachments, including child attachments and standalone PDFs. */
export async function loadPDFChoices(
  libraryID: number,
  currentItemID?: number,
): Promise<PDFChoice[]> {
  const search = new Zotero.Search();
  search.addCondition("libraryID", "is", String(libraryID));
  search.addCondition("itemType", "is", "attachment");
  const pdfTypeID = await Zotero.FileTypes.getIDFromMIMEType("application/pdf");
  if (pdfTypeID) search.addCondition("fileTypeID", "is", String(pdfTypeID));
  // Search defaults exclude deleted items and children of deleted parents.
  // quicksearch-titleCreatorYear must not be used: it silently adds noChildren.
  const ids = await search.search();
  if (!ids.length) return [];
  const attachments = await Zotero.Items.getAsync(ids);
  const pdfs = attachments.filter(
    (item) =>
      item.isPDFAttachment() && !item.deleted && item.libraryID === libraryID,
  );
  const parentIDs = [
    ...new Set(pdfs.map((item) => item.parentID).filter(Boolean)),
  ] as number[];
  const parents = parentIDs.length
    ? await Zotero.Items.getAsync(parentIDs)
    : [];
  await Zotero.Items.loadDataTypes([...pdfs, ...parents], ["itemData"]);
  const parentMap = new Map(parents.map((item) => [item.id, item]));
  const current = pdfs.find((item) => item.id === currentItemID);
  const choices: PDFChoice[] = [];
  for (const item of pdfs) {
    const parent = item.parentID ? parentMap.get(item.parentID) : undefined;
    if (item.parentID && (!parent || parent.deleted)) continue;
    let filename = "";
    try {
      filename = item.attachmentFilename || "";
    } catch {
      // An old malformed linked path must not hide every other attachment.
    }
    const title = String(item.getField("title") || filename || "PDF");
    const parentTitle = String(parent?.getField("title") || "");
    const description = parent
      ? [parent.firstCreator, parent.getField("date", true, true)]
          .filter(Boolean)
          .join(" · ")
      : "";
    choices.push({
      item,
      title,
      filename,
      parentTitle,
      description,
      sameParent:
        !!current?.parentID &&
        item.parentID === current.parentID &&
        item.id !== currentItemID,
      isCurrent: item.id === currentItemID,
      searchText: normalize(
        [title, filename, parentTitle, description].join("\n"),
      ),
    });
  }
  const rank = (choice: PDFChoice) =>
    choice.sameParent ? 0 : choice.isCurrent ? 1 : 2;
  return choices.sort(
    (a, b) =>
      rank(a) - rank(b) ||
      a.title.localeCompare(b.title) ||
      a.item.id - b.item.id,
  );
}

export function filterPDFChoices(
  choices: PDFChoice[],
  query: string,
): PDFChoice[] {
  // Preserve a phrase such as "ch -" instead of matching "ch" in the parent
  // title and an unrelated hyphen in its publication date.
  const phrase = normalize(query).trim().replace(/\s+/g, " ");
  return phrase
    ? choices.filter((choice) =>
        choice.searchText.replace(/\s+/g, " ").includes(phrase),
      )
    : choices;
}
