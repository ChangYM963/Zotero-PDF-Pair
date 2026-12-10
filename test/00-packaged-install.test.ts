import { assert } from "chai";
import { config, version } from "../package.json";
import { TranslationCache, digest } from "../src/modules/openaiCache";

function assertIsolatedProfile() {
  assert.include(
    String(Zotero.DataDirectory.dir).replaceAll("\\", "/"),
    "/.scaffold/test/data",
    "refuse to modify an ordinary Zotero library",
  );
  assert.include(
    Zotero.getProfileDirectory().path.replaceAll("\\", "/"),
    "/.scaffold/test/",
    "refuse to write preferences or caches in an ordinary profile",
  );
}

async function installXPI(AddonManager: any, path: string, expected: string) {
  const previousInstance = (Zotero as any)[config.addonInstance];
  const install = await AddonManager.getInstallForFile(
    Zotero.File.pathToFile(path.replaceAll("/", "\\")),
  );
  const detail = () =>
    JSON.stringify({
      appVersion: Services.appinfo.version,
      state: install?.state,
      error: install?.error,
      addon: install?.addon && {
        id: install.addon.id,
        version: install.addon.version,
        isCompatible: install.addon.isCompatible,
        appDisabled: install.addon.appDisabled,
      },
    });
  assert.isTrue(AddonManager.checkCompatibility);
  assert.isTrue(AddonManager.checkUpdateSecurity);
  assert.isOk(install?.addon, detail());
  assert.equal(install.error, 0, detail());
  assert.equal(install.addon.id, config.addonID, detail());
  assert.equal(install.addon.version, expected, detail());
  assert.isTrue(install.addon.isCompatible, detail());
  assert.isFalse(install.addon.appDisabled, detail());
  await install.install();
  const installed = await AddonManager.getAddonByID(config.addonID);
  assert.isOk(installed, detail());
  assert.equal(installed.id, config.addonID);
  assert.equal(installed.version, expected);
  assert.equal(installed.name, "Zotero PDF Pair");
  assert.equal(installed.creator.name, "Yiming Chang");
  assert.equal(installed.homepageURL, "https://changym963.github.io/");
  assert.isFalse(installed.temporarilyInstalled);
  assert.isTrue(installed.isActive, detail());
  const start = Date.now();
  while (Date.now() - start < 15000) {
    const current = (Zotero as any)[config.addonInstance];
    if (current !== previousInstance && current?.data.initialized) return;
    await Zotero.Promise.delay(100);
  }
  assert.fail("the newly installed XPI must complete startup");
}

async function makeAnnotation(parent: Zotero.Item, text: string) {
  const annotation = new Zotero.Item("annotation");
  annotation.libraryID = parent.libraryID;
  annotation.parentID = parent.id;
  annotation.annotationType = "highlight";
  annotation.annotationText = text;
  annotation.annotationColor = "#ffd400";
  annotation.annotationSortIndex = "00000|000000|00000";
  annotation.annotationPosition = JSON.stringify({
    pageIndex: 0,
    rects: [[52, 730, 250, 746]],
  });
  await annotation.saveTx();
  return annotation;
}

async function upgradeWithSentinels(AddonManager: any, xpi: string) {
  assertIsolatedProfile();
  const fixtureDir = String(
    Zotero.Prefs.get("pdfPairTest.fixtureDir"),
  ).replaceAll("/", "\\");
  assert.isTrue(fixtureDir.replaceAll("\\", "/").endsWith("/test/fixtures"));
  const savedPrefs = new Map<string, any>();
  const expectedPrefs = new Map<string, string | boolean>();
  const set = (name: string, value: string | boolean) => {
    savedPrefs.set(name, Zotero.Prefs.get(name));
    expectedPrefs.set(name, value);
    Zotero.Prefs.set(name, value);
  };
  const parent = new Zotero.Item("journalArticle");
  parent.setField("title", "PDF Pair isolated upgrade fixture");
  await parent.saveTx();
  let cachePath: string | undefined;
  try {
    set(
      "pdf2zh.llmApis",
      JSON.stringify([
        {
          service: "openai",
          activate: true,
          apiKey: "test-upgrade-openai-not-a-real-key",
          apiUrl: "https://api.openai.com/v1",
          model: "gpt-6.1-terra",
        },
        {
          service: "gemini",
          activate: true,
          apiKey: "test-upgrade-gemini-not-a-real-key",
          apiUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
          model: "gemini-3.8-flash",
        },
        {
          service: "qwenmt",
          activate: true,
          apiKey: "test-upgrade-qwen-not-a-real-key",
          apiUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
          model: "qwen-mt-flash",
          extraData: { pair_qwen_terms: "benchmark = 基准测试" },
        },
      ]),
    );
    set("pdf2zh.next_service", "qwenmt");
    set("pdf2zh.onDemandEnabled", false);
    set("zotero-pdf-pair.highlightProvider", "openai");
    set("zotero-pdf-pair.highlightModel", "gpt-5.6-luna");
    set("zotero-pdf-pair.highlightAPIAuto", false);
    const left = await Zotero.Attachments.importFromFile({
      file: PathUtils.join(fixtureDir, "original.pdf"),
      parentItemID: parent.id,
    });
    const right = await Zotero.Attachments.importFromFile({
      file: PathUtils.join(fixtureDir, "translation.pdf"),
      parentItemID: parent.id,
    });
    const leftPath = await left.getFilePathAsync();
    const rightPath = await right.getFilePathAsync();
    assert.isString(leftPath);
    assert.isString(rightPath);
    const originalHash = await IOUtils.computeHexDigest(
      leftPath as string,
      "sha256",
    );
    const translationHash = await IOUtils.computeHexDigest(
      rightPath as string,
      "sha256",
    );
    const marker =
      "urn:zotero-pdf-pair:pdf2zh:" + left.key + ":" + originalHash;
    right.setField("title", "ch - 已保存的升级测试译文");
    right.setField("url", marker);
    await right.saveTx();
    const a = await makeAnnotation(left, "upgrade annotation fixture");
    const b = await makeAnnotation(right, "升级标注测试");
    const annotations = [a, b].map((note) => ({
      id: note.id,
      key: note.key,
      parentID: note.parentID,
      text: note.annotationText,
      position: note.annotationPosition,
      color: note.annotationColor,
    }));
    const links = {
      [left.key + "." + a.key]: b.key,
      [right.key + "." + b.key]: a.key,
    };
    set(
      "zotero-pdf-pair.highlights." +
        left.libraryID +
        "." +
        [left.key, right.key].sort().join("."),
      JSON.stringify(links),
    );
    set(
      "zotero-pdf-pair.linkHighlights." +
        [left.id, right.id].sort((a, b) => a - b).join("."),
      true,
    );
    set(
      "zotero-pdf-pair.highlightAPIHits." + "a".repeat(64),
      JSON.stringify({ matches: [{ id: 0, quotes: ["benchmarks"] }] }),
    );
    const cacheDir = PathUtils.join(
      Zotero.getProfileDirectory().path,
      "zotero-pdf-pair-openai",
    );
    await IOUtils.makeDirectory(cacheDir, { ignoreExisting: true });
    const cacheID = await digest("isolated-upgrade-" + parent.key);
    cachePath = PathUtils.join(cacheDir, cacheID + ".json");
    const cacheValue = {
      version: 1,
      parts: {
        [cacheID]: { text: "升级后复用既有译文", input: 11, output: 7 },
      },
    };
    await IOUtils.writeJSON(cachePath, cacheValue);

    // This is a real AddonManager replacement: do not uninstall 1.0.0 first.
    await installXPI(AddonManager, xpi, version);

    for (const [name, expected] of expectedPrefs)
      assert.equal(
        Zotero.Prefs.get(name),
        expected,
        "preserved preference: " + name,
      );
    const savedLeft = await Zotero.Items.getAsync(left.id);
    const savedRight = await Zotero.Items.getAsync(right.id);
    assert.equal(savedLeft.key, left.key);
    assert.equal(savedRight.key, right.key);
    assert.equal(savedRight.parentID, parent.id);
    assert.equal(savedRight.getField("url"), marker);
    assert.sameMembers(parent.getAttachments(), [left.id, right.id]);
    assert.equal(
      await IOUtils.computeHexDigest(
        (await savedLeft.getFilePathAsync()) as string,
        "sha256",
      ),
      originalHash,
    );
    assert.equal(
      await IOUtils.computeHexDigest(
        (await savedRight.getFilePathAsync()) as string,
        "sha256",
      ),
      translationHash,
    );
    for (const note of annotations) {
      const saved = await Zotero.Items.getAsync(note.id);
      assert.equal(saved.key, note.key);
      assert.equal(saved.parentID, note.parentID);
      assert.equal(saved.annotationText, note.text);
      assert.equal(saved.annotationPosition, note.position);
      assert.equal(saved.annotationColor, note.color);
    }
    assert.deepEqual(await IOUtils.readJSON(cachePath), cacheValue);
    const cache = new TranslationCache(cachePath);
    await cache.load();
    await cache.translate(
      [{ page: 0, text: "cached source", id: cacheID }],
      async () => {
        throw Error("an existing cached translation must not call an API");
      },
      () => {},
      () => false,
    );
    const main = Zotero.getMainWindow() as any;
    const oldFetch = main.fetch;
    main.fetch = async () => {
      throw Error("an existing PDF translation must not access the network");
    };
    try {
      assert.equal(
        await (Zotero as any)[config.addonInstance].api.pdf2zh.run(
          left.id,
          false,
        ),
        "reused",
      );
      assert.sameMembers(parent.getAttachments(), [left.id, right.id]);
    } finally {
      main.fetch = oldFetch;
    }
  } finally {
    for (const [name, value] of savedPrefs) {
      if (value === undefined) Zotero.Prefs.clear(name);
      else Zotero.Prefs.set(name, value);
    }
    if (cachePath) await IOUtils.remove(cachePath, { ignoreAbsent: true });
    await parent.eraseTx();
  }
}

describe("packaged XPI installation", function () {
  this.timeout(90000);

  it("installs the distributed XPI permanently with compatibility checks enabled", async function () {
    assertIsolatedProfile();
    const { AddonManager } = ChromeUtils.importESModule(
      "resource://gre/modules/AddonManager.sys.mjs",
    );
    // Scaffold relaxes nightly compatibility by default. Exercise normal strict checks.
    AddonManager.checkCompatibility = true;
    AddonManager.checkUpdateSecurity = true;
    const xpiPath = String(Zotero.Prefs.get("pdfPairTest.xpiPath"));
    const previousPath = String(
      Zotero.Prefs.get("pdfPairTest.previousXpiPath") || "",
    );
    const old = await AddonManager.getAddonByID(config.addonID);
    if (old) await old.uninstall();
    if (previousPath) {
      await installXPI(AddonManager, previousPath, "1.0.0");
      await upgradeWithSentinels(AddonManager, xpiPath);
    } else {
      await installXPI(AddonManager, xpiPath, version);
    }
  });
});
