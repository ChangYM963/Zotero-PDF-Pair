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

function setup({
  custom,
  symlink,
  interrupt,
  denied,
  unavailable,
  missingError = 2,
} = {}) {
  const files = new Map(
    manifest.map((entry) => [
      dest + "/" + entry.path,
      {
        hash: entry.previous[0] || "new-file-collision",
        text: "old bundled data",
      },
    ]),
  );
  for (const entry of manifest)
    if (entry.create) files.delete(dest + "/" + entry.path);
  const preserved = [
    "config/config.toml",
    "translated/paper.pdf",
    "zotero-pdf2zh-next-venv/model",
  ];
  for (const name of preserved)
    files.set(dest + "/" + name, { hash: "user-hash", text: "user data" });
  if (custom) files.get(dest + "/" + custom).hash = "user-changed";
  const writes = [];
  const directories = new Set(["/", "/data", path.posix.dirname(dest), dest]);
  for (const p of files.keys())
    for (let d = path.posix.dirname(p); d !== "/"; d = path.posix.dirname(d))
      directories.add(d);
  const ctypes = {
    winLastError: 0,
    winapi_abi: {},
    uint32_t: {},
    char16_t: { ptr: {} },
    open(name) {
      assert.equal(name, "kernel32.dll");
      if (unavailable) throw Error("native check unavailable");
      return {
        close() {},
        declare(name) {
          assert.equal(name, "GetFileAttributesW");
          return (p) => {
            if (p === denied) {
              ctypes.winLastError = 5;
              return 0xffffffff;
            }
            if (p === symlink) return 0x410;
            if (files.has(p) || p.endsWith(".ready-v1")) return 0x80;
            if (directories.has(p)) return 0x10;
            ctypes.winLastError = missingError;
            return 0xffffffff;
          };
        },
      };
    },
  };
  const context = {
    rootURI: "jar:release!/",
    PathUtils: { ...path.posix, parent: path.posix.dirname },
    ChromeUtils: {
      importESModule(name) {
        assert.equal(name, "resource://gre/modules/ctypes.sys.mjs");
        return { ctypes };
      },
    },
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
      isWin: true,
      DataDirectory: { dir: "/data" },
      File: {
        pathToFile: (p) => ({ isSymlink: () => p === symlink }),
      },
    },
    IOUtils: {
      exists: async (p) => p.endsWith(".ready-v1") || files.has(p),
      makeDirectory: async () => {},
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
  const state = setup({ custom: manifest.find((entry) => !entry.create).path });
  await assert.rejects(state.prepare(), /未覆盖/);
  assert.equal(state.writes.length, 0);
});

test("does not overwrite a collision at a newly introduced file", async () => {
  const state = setup();
  const entry = manifest.find((entry) => entry.create);
  assert.ok(entry, "upgrade should introduce a lock/bootstrap resource");
  state.files.set(dest + "/" + entry.path, { hash: "custom", text: "custom" });
  await assert.rejects(state.prepare(), /未覆盖/);
  assert.equal(state.writes.length, 0);
});

test("does not silently recreate a deleted existing managed script", async () => {
  const state = setup();
  const entry = manifest.find((entry) => !entry.create);
  state.files.delete(dest + "/" + entry.path);
  await assert.rejects(state.prepare(), /缺失/);
  assert.equal(state.writes.length, 0);
});

test("rejects linked service directories before writes", async () => {
  const state = setup({ symlink: dest });
  await assert.rejects(state.prepare(), /符号链接/);
  assert.equal(state.writes.length, 0);
});

test("rejects linked ancestors, nested directories and temporary write paths", async () => {
  for (const symlink of [
    "/data/pdf2zh-local",
    dest + "/utils",
    dest + "/" + manifest[0].path + ".pdf-pair-update.tmp",
  ]) {
    const state = setup({ symlink });
    await assert.rejects(state.prepare(), /符号链接/);
    assert.equal(state.writes.length, 0);
  }
});

test("fails closed if native path inspection is unavailable or denied", async () => {
  for (const options of [{ unavailable: true }, { denied: dest }]) {
    const state = setup(options);
    await assert.rejects(state.prepare(), /无法检查 Windows 服务路径/);
    assert.equal(state.writes.length, 0);
  }
});

test("allows both Windows missing-path errors for new resources only", async () => {
  const state = setup({ missingError: 3 });
  assert.equal(await state.prepare(), dest);
  assert.equal(state.writes.length, manifest.length);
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
