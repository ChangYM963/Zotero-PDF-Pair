import { defineConfig } from "zotero-plugin-scaffold";
import pkg from "./package.json";
import { hardenedToolkitPlugin } from "./scripts/toolkit-hardening.mjs";

export default defineConfig({
  source: ["src", "addon"],
  dist: ".scaffold/build",
  name: pkg.config.addonName,
  id: pkg.config.addonID,
  namespace: pkg.config.addonRef,
  updateURL:
    "https://raw.githubusercontent.com/ChangYM963/Zotero-PDF-Pair/main/update.json",
  xpiDownloadLink:
    "https://github.com/ChangYM963/Zotero-PDF-Pair/releases/download/v{{version}}/zotero-pdf-pair-{{version}}.xpi",

  build: {
    // Keep the project's fixed update channel in the bundled manifest.
    makeManifest: { enable: false },
    assets: ["addon/**/*.*", "!addon/**/__pycache__/**", "!addon/**/*.pyc"],
    define: {
      ...pkg.config,
      author: pkg.author,
      description: pkg.description,
      homepage: pkg.homepage,
      buildVersion: pkg.version,
      buildTime: "{{buildTime}}",
    },
    prefs: {
      prefix: pkg.config.prefsPrefix,
    },
    esbuildOptions: [
      {
        entryPoints: ["src/index.ts"],
        define: {
          __env__: `"${process.env.NODE_ENV}"`,
        },
        bundle: true,
        plugins: [hardenedToolkitPlugin()],
        target: "firefox115",
        outfile: `.scaffold/build/addon/content/scripts/${pkg.config.addonRef}.js`,
      },
    ],
  },

  server: { devtools: false, startArgs: ["--no-remote"] },

  test: {
    entries:
      process.env.PDF_PAIR_DOCS === "1"
        ? ".scaffold/docs-tests"
        : process.env.PDF_PAIR_UPGRADE_TEST === "1"
          ? ".scaffold/upgrade-tests"
          : "test",
    watch: false,
    mocha: { timeout: 60000 },
    prefs: {
      "extensions.zotero.pdfPairTest.previousXpiPath":
        process.env.PDF_PAIR_TEST_PREVIOUS_XPI || "",
      "extensions.zotero.pdfPairTest.servicePreviousXpiPath":
        process.env.PDF_PAIR_TEST_SERVICE_PREVIOUS_XPI || "",
      "extensions.zotero.pdfPairTest.docs": process.env.PDF_PAIR_DOCS === "1",
      "extensions.zotero.pdfPairTest.docsStage":
        process.env.PDF_PAIR_DOCS_STAGE || "all",
      ...(process.env.PDF_PAIR_DOCS === "1"
        ? { "intl.locale.requested": "zh-CN" }
        : {}),
      "extensions.zotero.sync.autoSync": false,
      "extensions.zotero.automaticScraperUpdates": false,
      "extensions.zotero.httpServer.enabled": false,
      "extensions.zotero.pdfPairTest.localPage":
        process.env.PDF_PAIR_TEST_LOCAL_PAGE === "1",
      "extensions.zotero.pdfPairTest.liveOnePage":
        process.env.PDF_PAIR_TEST_LIVE_ONE === "1",
      "extensions.zotero.pdfPairTest.xpiPath":
        process.env.PDF_PAIR_TEST_XPI ||
        `${process.cwd().replaceAll("\\", "/")}/../../outputs/zotero-pdf-pair-${pkg.version}.xpi`,
      "extensions.zotero.pdfPairTest.fixtureDir": `${process.cwd().replaceAll("\\", "/")}/test/fixtures`,
    },
    waitForPlugin: `() => Zotero.${pkg.config.addonInstance}.data.initialized`,
  },

  // If you need to see a more detailed log, uncomment the following line:
  // logLevel: "trace",
});
