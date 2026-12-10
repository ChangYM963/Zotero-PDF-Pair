// Build-time security patch for the MIT-licensed toolkit 5.1.0-beta.13.
// Preserve its menu/prompt APIs while removing its obsolete global URL bridges.
// The pinned upstream digest and exact replacements fail closed on dependency drift.
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";

export const toolkitSourceSHA256 =
  "32724f58f0a1ea0f90e48dfebcb51ba627c695bbc4437f8ee407a05eda99633c";

function replaceOnce(source, before, after) {
  if (
    !source.includes(before) ||
    source.indexOf(before) !== source.lastIndexOf(before)
  ) {
    throw new Error(
      "Toolkit security patch no longer matches; review upstream before building.",
    );
  }
  return source.replace(before, after);
}

export function hardenToolkit(source) {
  if (
    createHash("sha256").update(source).digest("hex") !== toolkitSourceSHA256
  ) {
    throw new Error(
      "Unexpected toolkit source digest; refusing to build unreviewed URL bridges.",
    );
  }
  const begin = source.indexOf("//#region src/utils/debugBridge.ts");
  const end = source.indexOf("//#region src/managers/toolkitGlobal.ts");
  if (begin < 0 || end <= begin)
    throw new Error("Toolkit bridge regions not found.");
  // Both complete bridge implementations (including the remote addon installer)
  // are removed before bundling, rather than deleting shared handlers at runtime.
  let result = source.slice(0, begin) + source.slice(end);
  result = replaceOnce(result, "\tDebugBridge.setModule(instance);\n", "");
  result = replaceOnce(result, "\tPluginBridge.setModule(instance);\n", "");
  result = replaceOnce(result, "\tdebugBridge;\n\tpluginBridge;\n", "");
  result = replaceOnce(
    result,
    "\t\t\t\tthis._debug = toolkitGlobal_default.getInstance()?.debugBridge || {",
    "\t\t\t\tthis._debug = {",
  );
  if (
    /zotero:\/\/(?:plugin|ztoolkit-debug)|\b(?:DebugBridge|PluginBridge)\b|AddonManager\.getInstallForURL/.test(
      result,
    )
  ) {
    throw new Error("Toolkit URL bridge removal is incomplete.");
  }
  return result;
}

export function hardenedToolkitPlugin() {
  return {
    name: "pdf-pair-hardened-toolkit",
    setup(build) {
      let patched = 0;
      build.onStart(() => {
        patched = 0;
      });
      build.onLoad(
        { filter: /[\\/]zotero-plugin-toolkit[\\/]dist[\\/]index\.js$/ },
        async ({ path: file }) => {
          const contents = hardenToolkit(await readFile(file, "utf8"));
          patched++;
          return { contents, loader: "js", resolveDir: path.dirname(file) };
        },
      );
      build.onEnd((result) => {
        if (!result.errors.length && patched !== 1) {
          return {
            errors: [
              {
                text: "Toolkit security patch was not applied exactly once; refusing this build.",
              },
            ],
          };
        }
      });
    },
  };
}
