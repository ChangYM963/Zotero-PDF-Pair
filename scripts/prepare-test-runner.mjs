// Keep the pinned scaffold test runner confined to its own process on Windows.
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
if (process.env.PDF_PAIR_UPGRADE_TEST === "1") {
  if (!process.env.PDF_PAIR_TEST_PREVIOUS_XPI)
    throw new Error("Upgrade tests require the previously released XPI");
  fs.mkdirSync(".scaffold/upgrade-tests", { recursive: true });
  fs.writeFileSync(
    ".scaffold/upgrade-tests/upgrade.test.ts",
    'import "../../test/00-packaged-install.test";\nimport "../../test/managedUpgrade.integration.test";\n',
  );
}
if (process.env.PDF_PAIR_DOCS === "1") {
  fs.mkdirSync(".scaffold/docs-tests", { recursive: true });
  fs.writeFileSync(
    ".scaffold/docs-tests/documentation.test.ts",
    'import "../../test/00-packaged-install.test";\nimport "../../test/zz-documentation.integration.test";\n',
  );
}
const dir = "node_modules/zotero-plugin-scaffold/dist/shared";
const file = fs
  .readdirSync(dir)
  .find(
    (f) =>
      f.endsWith(".mjs") &&
      fs.readFileSync(path.join(dir, f), "utf8").includes("class ZoteroRunner"),
  );
if (!file)
  throw new Error(
    "Pinned scaffold runner not found; inspect dependency changes before testing",
  );
const target = path.join(dir, file);
let source = fs.readFileSync(target, "utf8");
source = source.replace(
  "spawn(this.options.binary.path, args, { env })",
  "spawn(this.options.binary.path, args, { env, windowsHide: true })",
);
source = source.replace(
  "this.zotero?.kill();\n    killZotero();",
  "this.zotero?.kill(); // Stop only the runner-owned test process",
);
source = source.replace(
  "await this.remoteFirefox.connect(remotePort);",
  `let startupTimer, startupExit;
    try {
      await Promise.race([
        this.remoteFirefox.connect(remotePort),
        new Promise((_, reject) => {
          startupExit = (code, signal) => {
            // Windows may hand off from the launcher to a second app process.
            if (code === 0 && !signal) return;
            reject(new Error("Isolated Zotero exited before debugger startup: " + code + "/" + signal));
          };
          this.zotero.once("close", startupExit);
          startupTimer = setTimeout(() => reject(new Error("Isolated Zotero debugger startup timed out")), 60000);
        })
      ]);
    } finally {
      clearTimeout(startupTimer);
      if (startupExit) this.zotero.off("close", startupExit);
    }`,
);
source = source.replace(
  "duration: test.duration, error, indents: indents + 1",
  "duration: test.duration, error: { message: error.message, stack: error.stack, actual: error.actual, expected: error.expected }, indents: indents + 1",
);
if (/\bkillZotero\(\);/.test(source))
  throw new Error("Refusing test runner with process-wide Zotero shutdown");
if (!source.includes("windowsHide: true"))
  throw new Error("Unable to configure hidden test startup");
fs.writeFileSync(target, source);
