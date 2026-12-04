import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import vm from "node:vm";
import path from "node:path";
import assert from "node:assert/strict";
import test from "node:test";

const script = readFileSync(
  new URL("../addon/content/scripts/ondemand.js", import.meta.url),
  "utf8",
);
const manifest = JSON.parse(
  readFileSync(new URL("../addon/managed/release-files.json", import.meta.url)),
);
const hash = (text) => createHash("sha256").update(text).digest("hex");
const dest = "/data/pdf2zh-local/server-4.1.8-on1";

function setup({ custom, symlink, interrupt } = {}) {
  const files = new Map(
    manifest.map((entry) => [
      dest + "/" + entry.path,
      { hash: entry.previous[0], text: "old bundled data" },
    ]),
  );
  const preserved = [
    "config/config.toml",
    "translated/paper.pdf",
    "zotero-pdf2zh-next-venv/model",
  ];
  for (const name of preserved)
    files.set(dest + "/" + name, { hash: "user-hash", text: "user data" });
  if (custom) files.get(dest + "/" + custom).hash = "user-changed";
  const writes = [];
  const context = {
    rootURI: "jar:release!/",
    PathUtils: path.posix,
    Services: {
      io: {
        newURI: () => ({
          QueryInterface: () => ({
            JARFile: { QueryInterface: () => ({ file: {} }) },
          }),
        }),
      },
    },
    Ci: {},
    Cc: {
      "@mozilla.org/libjar/zip-reader;1": {
        createInstance: () => ({
          open() {},
          close() {},
          getInputStream: (name) => ({
            text: name.endsWith("release-files.json")
              ? JSON.stringify(manifest)
              : readFileSync(
                  new URL("../addon/" + name, import.meta.url),
                  "utf8",
                ),
          }),
        }),
      },
      "@mozilla.org/intl/converter-input-stream;1": {
        createInstance: () => ({
          init(stream) {
            this.text = stream.text;
          },
          readString(_count, out) {
            out.value = this.text;
            this.text = "";
            return out.value.length;
          },
          close() {},
        }),
      },
    },
    Zotero: {
      DataDirectory: { dir: "/data" },
      File: {
        pathToFile: (p) => ({ isSymlink: () => p === symlink }),
      },
    },
    IOUtils: {
      exists: async () => true,
      computeHexDigest: async (p) => files.get(p).hash,
      writeUTF8: async (p, text, options) => {
        if (writes.length === interrupt)
          throw new Error("simulated interruption");
        assert.equal(options.tmpPath, p + ".pdf-pair-update.tmp");
        writes.push(p);
        files.set(p, { hash: hash(text), text });
      },
    },
  };
  vm.runInNewContext(script, context);
  return { prepare: context.PDF2zhOnDemand.prepare, files, writes, preserved };
}

test("refreshes known bundled resources, keeps environments and PDFs, and repeats without writes", async () => {
  const state = setup();
  assert.equal(await state.prepare(), dest);
  for (const entry of manifest)
    assert.equal(state.files.get(dest + "/" + entry.path).hash, entry.sha256);
  for (const p of state.preserved)
    assert.equal(state.files.get(dest + "/" + p).text, "user data");
  assert.equal(state.writes.length, manifest.length);
  await state.prepare();
  assert.equal(state.writes.length, manifest.length);
});

test("rejects custom edits before replacing any bundled files", async () => {
  const state = setup({ custom: manifest.at(-1).path });
  await assert.rejects(state.prepare(), /未覆盖/);
  assert.equal(state.writes.length, 0);
});

test("rejects linked service directories before writes", async () => {
  const state = setup({ symlink: dest });
  await assert.rejects(state.prepare(), /符号链接/);
  assert.equal(state.writes.length, 0);
});

test("resumes after interrupted replacement without touching user data", async () => {
  const state = setup({ interrupt: 2 });
  await assert.rejects(state.prepare(), /simulated interruption/);
  const resumed = setup();
  for (const [p, v] of state.files) resumed.files.set(p, v);
  await resumed.prepare();
  assert.equal(resumed.writes.length, manifest.length - 2);
  for (const p of state.preserved)
    assert.equal(resumed.files.get(dest + "/" + p).text, "user data");
});
