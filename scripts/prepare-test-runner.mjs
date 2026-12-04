// Keep the pinned scaffold test runner confined to its own process on Windows.
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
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
  "duration: test.duration, error, indents: indents + 1",
  "duration: test.duration, error: { message: error.message, stack: error.stack, actual: error.actual, expected: error.expected }, indents: indents + 1",
);
if (/\bkillZotero\(\);/.test(source))
  throw new Error("Refusing test runner with process-wide Zotero shutdown");
if (!source.includes("windowsHide: true"))
  throw new Error("Unable to configure hidden test startup");
fs.writeFileSync(target, source);
