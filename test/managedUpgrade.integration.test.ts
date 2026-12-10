import { assert } from "chai";
import { config } from "../package.json";

function readZipText(zip: nsIZipReader, path: string) {
  const reader = Cc[
    "@mozilla.org/intl/converter-input-stream;1"
  ].createInstance(Ci.nsIConverterInputStream);
  reader.init(zip.getInputStream(path), "UTF-8", 0, 0);
  try {
    const chunk: { value?: string } = {};
    let text = "";
    while (reader.readString(8192, chunk)) text += chunk.value;
    return text;
  } finally {
    reader.close();
  }
}

describe("managed service upgrade from the previous released XPI", function () {
  this.timeout(60000);

  it("migrates 1.0.0 resources while preserving settings, PDFs and existing environments", async function () {
    const previousPath = String(
      Zotero.Prefs.get("pdfPairTest.servicePreviousXpiPath") || "",
    );
    if (!previousPath) return this.skip();
    const dataDir = Zotero.DataDirectory.dir;
    assert.include(dataDir.replaceAll("\\", "/"), "/.scaffold/test/data");
    const dir = await IOUtils.createUniqueDirectory(
      dataDir,
      "pair-service-upgrade-test",
    );
    const service = PathUtils.join(dir, "pdf2zh-local", "server-4.1.8-on1");
    try {
      await IOUtils.makeDirectory(service, { createAncestors: true });
      const oldZip = Cc["@mozilla.org/libjar/zip-reader;1"].createInstance(
        Ci.nsIZipReader,
      );
      oldZip.open(Zotero.File.pathToFile(previousPath.replaceAll("/", "\\")));
      try {
        const oldManifest = JSON.parse(readZipText(oldZip, "manifest.json"));
        assert.equal(oldManifest.version, "1.0.0");
        assert.equal(oldManifest.applications.zotero.id, config.addonID);
        const prefix = "managed/server/";
        const entries = oldZip.findEntries(prefix + "*");
        let extracted = 0;
        while (entries.hasMore()) {
          const name = entries.getNext();
          if (oldZip.getEntry(name).isDirectory) continue;
          assert.isTrue(name.startsWith(prefix));
          const parts = name.slice(prefix.length).split("/");
          assert.isTrue(
            parts.every((part) => /^[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(part)),
            "only safe managed service resource paths may be extracted",
          );
          const target = PathUtils.join(service, ...parts);
          await IOUtils.makeDirectory(PathUtils.parent(target), {
            createAncestors: true,
            ignoreExisting: true,
          });
          oldZip.extract(name, Zotero.File.pathToFile(target));
          extracted++;
        }
        assert.isAbove(
          extracted,
          10,
          "the old service must really be extracted",
        );
      } finally {
        oldZip.close();
      }
      await IOUtils.writeUTF8(
        PathUtils.join(service, ".ready-v1"),
        "4.1.8-on1",
      );

      const sentinels = new Map<string, string>();
      for (const [relative, text] of [
        ["config/config.toml", 'api_key = "test-upgrade-not-a-real-key"\n'],
        ["config/config.json", '{"preserve":"user settings"}\n'],
        [
          "config/venv.json",
          '{"preserve":"custom environment configuration"}\n',
        ],
        [
          "zotero-pdf2zh-next-venv/Scripts/python.exe",
          "inert environment sentinel",
        ],
        ["zotero-pdf2zh-next-venv/models/fixture.bin", "inert model sentinel"],
      ]) {
        const target = PathUtils.join(service, ...relative.split("/"));
        await IOUtils.makeDirectory(PathUtils.parent(target), {
          createAncestors: true,
          ignoreExisting: true,
        });
        await IOUtils.writeUTF8(target, text);
        sentinels.set(target, await IOUtils.computeHexDigest(target, "sha256"));
      }
      const fixtureDir = String(
        Zotero.Prefs.get("pdfPairTest.fixtureDir"),
      ).replaceAll("/", "\\");
      assert.isTrue(
        fixtureDir.replaceAll("\\", "/").endsWith("/test/fixtures"),
      );
      const translated = PathUtils.join(
        service,
        "translated",
        "upgrade-test.pdf",
      );
      await IOUtils.makeDirectory(PathUtils.parent(translated), {
        createAncestors: true,
      });
      await IOUtils.write(
        translated,
        await IOUtils.read(PathUtils.join(fixtureDir, "translation.pdf")),
      );
      sentinels.set(
        translated,
        await IOUtils.computeHexDigest(translated, "sha256"),
      );
      const ready = PathUtils.join(service, ".ready-v1");
      sentinels.set(ready, await IOUtils.computeHexDigest(ready, "sha256"));

      const { AddonManager } = ChromeUtils.importESModule(
        "resource://gre/modules/AddonManager.sys.mjs",
      );
      const installed = await AddonManager.getAddonByID(config.addonID);
      const rootURI = installed.getResourceURI("").spec;
      const newZip = Cc["@mozilla.org/libjar/zip-reader;1"].createInstance(
        Ci.nsIZipReader,
      );
      const newFile = Services.io
        .newURI(rootURI)
        .QueryInterface(Ci.nsIJARURI)
        .JARFile.QueryInterface(Ci.nsIFileURL).file;
      newZip.open(newFile);
      let manifest: Array<{
        path: string;
        sha256: string;
        previous: string[];
        create?: boolean;
      }>;
      try {
        manifest = JSON.parse(
          readZipText(newZip, "managed/release-files.json"),
        );
      } finally {
        newZip.close();
      }
      let changed = 0;
      for (const entry of manifest) {
        const target = PathUtils.join(service, ...entry.path.split("/"));
        if (await IOUtils.exists(target)) {
          const previousHash = await IOUtils.computeHexDigest(target, "sha256");
          if (previousHash !== entry.sha256) {
            assert.include(
              entry.previous,
              previousHash,
              "released bytes must be allowed: " + entry.path,
            );
            changed++;
          }
        } else {
          assert.isTrue(
            entry.create,
            "new resources must explicitly allow creation: " + entry.path,
          );
        }
      }
      assert.isAbove(
        changed,
        0,
        "the test must cover existing resource replacements",
      );
      const additions = [
        "managed_bootstrap.py",
        "requirements-server.lock",
        "requirements-next.lock",
        "requirements-legacy.lock",
        "utils/locked_dependencies.py",
      ];
      for (const relative of additions)
        assert.isFalse(
          await IOUtils.exists(PathUtils.join(service, ...relative.split("/"))),
          "absent from 1.0.0: " + relative,
        );

      const mockZotero = Object.create(Zotero);
      Object.defineProperty(mockZotero, "DataDirectory", { value: { dir } });
      Object.defineProperty(mockZotero, "getMainWindow", {
        value: () => {
          throw Error("resource migration must not open UI or use fetch");
        },
      });
      const context: any = {
        Zotero: mockZotero,
        Services,
        ChromeUtils,
        Cc: new Proxy(Cc, {
          get(target, property) {
            if (property === "@mozilla.org/process/util;1")
              throw Error("resource migration must not launch a process");
            return Reflect.get(target, property);
          },
        }),
        Ci,
        IOUtils,
        PathUtils,
        rootURI,
      };
      Services.scriptloader.loadSubScript(
        installed.getResourceURI("content/scripts/ondemand.js").spec,
        context,
      );
      const prepare = context.PDF2zhOnDemand.prepare;
      assert.equal(await prepare(), service);
      const modifiedTimes = new Map<string, number>();
      for (const entry of manifest) {
        const target = PathUtils.join(service, ...entry.path.split("/"));
        assert.equal(
          await IOUtils.computeHexDigest(target, "sha256"),
          entry.sha256,
          "upgraded resource: " + entry.path,
        );
        modifiedTimes.set(target, (await IOUtils.stat(target)).lastModified);
      }
      for (const relative of additions)
        assert.isTrue(
          await IOUtils.exists(PathUtils.join(service, ...relative.split("/"))),
          "added resource: " + relative,
        );
      for (const [target, hash] of sentinels)
        assert.equal(
          await IOUtils.computeHexDigest(target, "sha256"),
          hash,
          "preserved user resource hash",
        );

      assert.equal(await prepare(), service);
      for (const [target, modified] of modifiedTimes)
        assert.equal(
          (await IOUtils.stat(target)).lastModified,
          modified,
          "a repeated prepare must not rewrite resources",
        );
      for (const [target, hash] of sentinels)
        assert.equal(
          await IOUtils.computeHexDigest(target, "sha256"),
          hash,
          "preserved after repeated preparation",
        );
    } finally {
      assert.isTrue(
        dir
          .replaceAll("\\", "/")
          .startsWith(dataDir.replaceAll("\\", "/") + "/"),
        "cleanup must stay within this isolated test data directory",
      );
      await IOUtils.remove(dir, { recursive: true });
    }
  });
});
