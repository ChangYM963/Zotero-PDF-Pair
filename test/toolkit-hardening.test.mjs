import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  hardenToolkit,
  hardenedToolkitPlugin,
} from "../scripts/toolkit-hardening.mjs";

const original = readFileSync(
  new URL(import.meta.resolve("zotero-plugin-toolkit")),
  "utf8",
);

test("removes both complete protocol bridges while preserving UI implementations", () => {
  const hardened = hardenToolkit(original);
  assert.doesNotMatch(
    hardened,
    /zotero:\/\/(?:plugin|ztoolkit-debug)|\b(?:DebugBridge|PluginBridge)\b|AddonManager\.getInstallForURL/,
  );
  for (const name of [
    "MenuManager",
    "PromptManager",
    "ProgressWindowHelper",
    "FilePickerHelper",
    "DialogHelper",
  ]) {
    const begin = original.indexOf(`var ${name} = class`);
    assert.ok(begin >= 0, `missing original ${name}`);
    const end = original.indexOf("//#endregion", begin);
    assert.ok(
      hardened.includes(original.slice(begin, end)),
      `${name} implementation must be preserved`,
    );
  }
  assert.ok(
    hardened.includes("this._debug = {"),
    "debug compatibility property has no global side effects",
  );
  assert.doesNotMatch(hardened, /(?:DebugBridge|PluginBridge)\.setModule/);
});

test("rejects modified, upgraded, or already patched dependencies", () => {
  assert.throws(() => hardenToolkit(original + "\n"), /digest/);
  assert.throws(
    () => hardenToolkit(original.replace('"5.1.0-beta.13"', '"6.0.0"')),
    /digest/,
  );
  assert.throws(() => hardenToolkit(hardenToolkit(original)), /digest/);
});

test("build fails if bundling bypasses the audited toolkit module", () => {
  let start, finish;
  hardenedToolkitPlugin().setup({
    onStart(fn) {
      start = fn;
    },
    onLoad() {},
    onEnd(fn) {
      finish = fn;
    },
  });
  start();
  assert.match(
    finish({ errors: [] }).errors[0].text,
    /not applied exactly once/,
  );
});
