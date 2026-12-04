import { assert } from "chai";
import { config, version } from "../package.json";

describe("packaged XPI installation", function () {
  this.timeout(30000);

  it("installs the distributed XPI permanently with compatibility checks enabled", async function () {
    assert.include(
      String(Zotero.DataDirectory.dir).replaceAll("\\", "/"),
      "/.scaffold/test/data",
    );
    const { AddonManager } = ChromeUtils.importESModule(
      "resource://gre/modules/AddonManager.sys.mjs",
    );
    // Scaffold relaxes nightly compatibility by default. Exercise normal strict checks.
    AddonManager.checkCompatibility = true;
    AddonManager.checkUpdateSecurity = true;
    const xpiPath = String(Zotero.Prefs.get("pdfPairTest.xpiPath")).replaceAll(
      "/",
      "\\",
    );
    const file = Zotero.File.pathToFile(xpiPath);
    const old = await AddonManager.getAddonByID(config.addonID);
    if (old) await old.uninstall();
    const install = await AddonManager.getInstallForFile(file);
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
          signedState: install.addon.signedState,
          type: install.addon.type,
        },
      });
    assert.isTrue(
      AddonManager.checkCompatibility,
      "test must keep normal compatibility checks",
    );
    assert.isOk(install?.addon, detail());
    assert.equal(install.error, 0, detail());
    assert.isTrue(install.addon.isCompatible, detail());
    assert.isFalse(install.addon.appDisabled, detail());
    await install.install();
    const installed = await AddonManager.getAddonByID(config.addonID);
    assert.isOk(installed, detail());
    assert.equal(installed.version, version);
    assert.equal(installed.name, "Zotero PDF Pair");
    assert.equal(installed.creator.name, "Yiming Chang");
    assert.equal(installed.homepageURL, "https://changym963.github.io/");
    assert.isFalse(
      installed.temporarilyInstalled,
      "must use the permanent XPI install path",
    );
    assert.isTrue(installed.isActive, detail());
    const start = Date.now();
    while (
      !Zotero[config.addonInstance]?.data.initialized &&
      Date.now() - start < 15000
    ) {
      await Zotero.Promise.delay(100);
    }
    assert.isTrue(
      Zotero[config.addonInstance]?.data.initialized,
      "packaged plugin startup completes",
    );
  });
});
