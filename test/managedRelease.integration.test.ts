import { assert } from "chai";
import { config } from "../package.json";

describe("managed service release resources", function () {
  it("extracts and refreshes the packaged service without starting it or changing user data", async function () {
    const dataDir = Zotero.DataDirectory.dir;
    assert.include(dataDir.replaceAll("\\", "/"), "/.scaffold/test/data");
    const dir = await IOUtils.createUniqueDirectory(
      dataDir,
      "pair-release-test",
    );
    try {
      const { AddonManager } = ChromeUtils.importESModule(
        "resource://gre/modules/AddonManager.sys.mjs",
      );
      const installed = await AddonManager.getAddonByID(config.addonID);
      const mockZotero = Object.create(Zotero);
      Object.defineProperty(mockZotero, "DataDirectory", { value: { dir } });
      const context: any = {
        Zotero: mockZotero,
        Services,
        Cc,
        Ci,
        IOUtils,
        PathUtils,
        rootURI: installed.getResourceURI("").spec,
      };
      Services.scriptloader.loadSubScript(
        installed.getResourceURI("content/scripts/ondemand.js").spec,
        context,
      );
      const prepare = context.PDF2zhOnDemand.prepare;
      const service = await prepare();
      const sentinel = PathUtils.join(service, "config", "user-config.txt");
      await IOUtils.writeUTF8(sentinel, "preserve user settings");
      assert.equal(await prepare(), service);
      assert.equal(await IOUtils.readUTF8(sentinel), "preserve user settings");
      const html = await IOUtils.readUTF8(
        PathUtils.join(service, "index.html"),
      );
      assert.include(html, "https://changym963.github.io/");
      assert.notInclude(html, "guaguastandup");
      await IOUtils.writeUTF8(
        PathUtils.join(service, "index.html"),
        "custom dashboard",
      );
      let error = "";
      try {
        await prepare();
      } catch (e) {
        error = String(e);
      }
      assert.include(error, "未覆盖");
      assert.equal(
        await IOUtils.readUTF8(PathUtils.join(service, "index.html")),
        "custom dashboard",
      );
      assert.equal(await IOUtils.readUTF8(sentinel), "preserve user settings");
    } finally {
      assert.isTrue(
        dir
          .replaceAll("\\", "/")
          .startsWith(dataDir.replaceAll("\\", "/") + "/"),
        "cleanup must stay in the isolated test directory",
      );
      await IOUtils.remove(dir, { recursive: true });
    }
  });
});
