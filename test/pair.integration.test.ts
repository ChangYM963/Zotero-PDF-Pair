import { assert } from "chai";

const delay = (ms: number) => Zotero.Promise.delay(ms);
async function until(check: () => any, label: string, timeout = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (check()) return;
    await delay(100);
  }
  throw new Error(`Timed out: ${label}`);
}

describe("PDF Pair on Zotero 10.0.6 (isolated fixtures)", function () {
  this.timeout(90000);

  it("opens two PDFs, synchronizes real viewer positions, pauses, and cleans up", async function () {
    const debugErrors: string[] = [];
    const originalDebug = Zotero.debug;
    Zotero.debug = function (message: any, ...args: any[]) {
      if (String(message).includes("PDF Pair scroll sync failed"))
        debugErrors.push(String(message));
      return originalDebug.call(Zotero, message, ...args);
    };
    let step = "profile guard";
    try {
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
      step = "create parent";
      const parent = new Zotero.Item("journalArticle");
      parent.setField("title", "PDF Pair isolated test fixture");
      await parent.saveTx();
      step = "import original";
      const left = await Zotero.Attachments.importFromFile({
        file: `${fixtureDir}/original.pdf`.replaceAll("/", "\\"),
        parentItemID: parent.id,
      });
      step = "import translation";
      const right = await Zotero.Attachments.importFromFile({
        file: `${fixtureDir}/translation.pdf`.replaceAll("/", "\\"),
        parentItemID: parent.id,
      });
      left.setField("title", "Full Text PDF");
      right.setField("title", "ch - 中文译文");
      await left.saveTx();
      await right.saveTx();
      step = "create annotation";
      const annotation = new Zotero.Item("annotation");
      annotation.libraryID = left.libraryID;
      annotation.parentID = left.id;
      annotation.annotationType = "highlight";
      annotation.annotationText = "PDF Pair isolated annotation fixture";
      annotation.annotationColor = "#ffd400";
      annotation.annotationSortIndex = "00000|000000|00000";
      annotation.annotationPosition = JSON.stringify({
        pageIndex: 0,
        rects: [[52, 730, 250, 746]],
      });
      await annotation.saveTx();
      step = "get factory";
      const factory = (Zotero as any).ZoteroPDFPair.api.splitView;
      step = "open native reader";
      const reader = await Zotero.Reader.open(left.id);
      await reader._initPromise;
      await delay(500);
      step = "select translated child attachment from reader menu flow";
      const opening = factory.handleSplitView(reader);
      const doc = Zotero.getMainWindow().document;
      await until(
        () =>
          doc.querySelector(
            '[data-pdf-pair-picker="true"][data-loading="false"]',
          ),
        "loaded attachment picker",
      );
      const picker = doc.querySelector('[data-pdf-pair-picker="true"]')!;
      const firstChoice = picker.querySelector(
        ".command[data-item-id]",
      ) as HTMLElement;
      assert.equal(
        firstChoice.dataset.itemId,
        String(right.id),
        "unopened sibling translation offered first",
      );
      firstChoice.click();
      await opening;
      assert.equal(
        factory.stateMap.get(reader.tabID)?.rightItemID,
        right.id,
        "selected translation loaded in the right pane",
      );
      step = "read split state";
      const state = factory.stateMap.get(reader.tabID);
      assert.isOk(state, "split state created");
      await until(
        () =>
          factory.getViewerContainerFromBrowser(state.leftBrowser) &&
          factory.getViewerContainerFromBrowser(state.rightBrowser),
        "PDF viewers",
      );
      await delay(1200);
      factory.cacheViewerContainers(reader.tabID);
      step = "read viewers";
      const lc = factory.getViewerContainerFromBrowser(state.leftBrowser);
      const rc = factory.getViewerContainerFromBrowser(state.rightBrowser);
      assert.isAbove(lc.clientHeight, 100);
      assert.isAbove(rc.clientHeight, 100);
      assert.isOk(state.controls, "comparison controls are visible");
      assert.isBelow(
        state.controls.clientHeight,
        90,
        "toolbar fits without excessive wrapping",
      );
      assert.isAtMost(
        state.leftBrowser.getBoundingClientRect().right,
        state.rightBrowser.getBoundingClientRect().left + 1,
        "reader panes are side by side",
      );
      const lir = factory.getInternalReaderFromBrowser(state.leftBrowser);
      const rir = factory.getInternalReaderFromBrowser(state.rightBrowser);
      await Promise.all([
        factory.getPdfViewerFromReader(lir)?.pagesPromise,
        factory.getPdfViewerFromReader(rir)?.pagesPromise,
      ]);
      assert.equal(lir._state.annotations.length, 1, "left annotation loaded");
      assert.equal(
        rir._state.annotations.length,
        0,
        "right annotations remain independent",
      );
      const geom = (c: any, pageNo: number) => {
        const page = c.querySelector(`.page[data-page-number="${pageNo}"]`);
        assert.isOk(page, `page ${pageNo} exists`);
        const pr = page.getBoundingClientRect();
        const cr = c.getBoundingClientRect();
        return { top: c.scrollTop + pr.top - cr.top, height: pr.height };
      };
      const promote = (side: "left" | "right", c: any) => {
        const w = c.ownerDocument.defaultView;
        c.dispatchEvent(
          new w.WheelEvent("wheel", { bubbles: true, deltaY: 1 }),
        );
      };
      // Move actual scroll containers; wheel dispatch selects the user's controlling pane.
      step = "sync left";
      factory.setPrimarySide(reader.tabID, "left");
      promote("left", lc);
      let l = geom(lc, 3);
      let r = geom(rc, 3);
      lc.scrollTop = l.top + l.height * 0.3;
      await until(
        () =>
          Math.abs(
            rc.scrollTop - (geom(rc, 3).top + geom(rc, 3).height * 0.3),
          ) < 8,
        "left to right page-relative scroll",
      );
      // Gecko's privileged input API generates a trusted wheel event in the PDF frame.
      const rightWindow = Components.utils.unwaiveXrays(
        rc.ownerDocument.defaultView,
      );
      const wheelRect = rc.getBoundingClientRect();
      rightWindow.windowUtils.sendWheelEvent(
        wheelRect.left + 80,
        wheelRect.top + 100,
        0,
        24,
        0,
        0,
        0,
        0,
        1,
        0,
      );
      await until(
        () => state.primarySide === "right",
        "trusted right-side wheel takes control",
      );
      l = geom(lc, 2);
      r = geom(rc, 2);
      rc.scrollTop = r.top + r.height * 0.45;
      await until(
        () =>
          Math.abs(
            lc.scrollTop - (geom(lc, 2).top + geom(lc, 2).height * 0.45),
          ) < 8,
        "right to left page-relative scroll",
      );
      factory.setPrimarySide(reader.tabID, null);
      const pausedLeft = lc.scrollTop;
      promote("right", rc);
      rc.scrollTop += 160;
      await delay(400);
      assert.isNull(
        state.primarySide,
        "wheel must not re-enable paused synchronization",
      );
      assert.closeTo(
        lc.scrollTop,
        pausedLeft,
        1,
        "pause keeps other pane still",
      );
      // Calibrate a one-page-plus-fraction offset while synchronization is paused.
      l = geom(lc, 2);
      r = geom(rc, 3);
      lc.scrollTop = l.top + l.height * 0.2;
      rc.scrollTop = r.top + r.height * 0.4;
      await delay(200);
      (
        state.controls.querySelector('[data-action="calibrate"]') as any
      ).click();
      assert.closeTo(
        state.alignmentOffset,
        1.2,
        0.03,
        "calibration records continuous page offset",
      );
      const stored = (Zotero.getMainWindow() as any).Zotero_Tabs._getTab(
        reader.tabID,
      ).tab.data;
      assert.closeTo(
        stored.alignmentOffset,
        state.alignmentOffset,
        0.00001,
        "session stores calibration",
      );
      factory.setPrimarySide(reader.tabID, "left");
      l = geom(lc, 3);
      r = geom(rc, 4);
      lc.scrollTop = l.top + l.height * 0.2;
      await until(
        () =>
          Math.abs(
            rc.scrollTop - (geom(rc, 4).top + geom(rc, 4).height * 0.4),
          ) < 12,
        "calibrated alignment follows across pages",
      );
      (state.controls.querySelector('[data-action="reset"]') as any).click();
      r = geom(rc, 3);
      await until(
        () =>
          Math.abs(
            rc.scrollTop - (geom(rc, 3).top + geom(rc, 3).height * 0.2),
          ) < 8,
        "reset returns to same page",
      );
      (Zotero.getMainWindow() as any).Zotero_Tabs.close(reader.tabID);
      await until(
        () => !factory.stateMap.has(reader.tabID),
        "close removes split state",
      );
      const normal = await Zotero.Reader.open(left.id);
      await normal._initPromise;
      assert.equal(
        left.getAnnotations().length,
        1,
        "existing annotation retained after split closes",
      );
      (Zotero.getMainWindow() as any).Zotero_Tabs.close(normal.tabID);
    } catch (error) {
      const f = (Zotero as any).ZoteroPDFPair.api.splitView;
      const st = [...f.stateMap.values()][0] as any;
      let detail = "";
      if (st) {
        const l = f.getViewerContainerFromBrowser(st.leftBrowser);
        const r = f.getViewerContainerFromBrowser(st.rightBrowser);
        detail = JSON.stringify({
          errors: debugErrors,
          last: st.lastPrimaryScroll,
          pending: st.scrollSyncRAFPending,
          raf: st.scrollSyncRAFID,
          primary: st.primarySide,
          paused: st.syncPaused,
          zoom: st.zoomingCount,
          ctrl: st.ctrlPressed,
          offset: st.alignmentOffset,
          leftTop: l?.scrollTop,
          rightTop: r?.scrollTop,
          lpages: l ? f.getPageGeometries(l) : [],
          rpages: r ? f.getPageGeometries(r) : [],
        });
      }
      throw new Error(
        detail +
          "\n" +
          step +
          ": " +
          String(error) +
          "\n" +
          String((error as any)?.stack || ""),
      );
    } finally {
      Zotero.debug = originalDebug;
    }
  });
});
