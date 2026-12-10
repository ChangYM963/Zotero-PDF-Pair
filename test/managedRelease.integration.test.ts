import { assert } from "chai";
import { config } from "../package.json";

// Create a real Windows junction without a shell, administrator privileges, or
// developer-mode symlinks. Both ends must stay inside the isolated fixture root.
function junctionTools(root: string) {
  const { ctypes } = ChromeUtils.importESModule(
    "resource://gre/modules/ctypes.sys.mjs",
  ) as any;
  const dll = ctypes.open("kernel32.dll");
  const define = (name: string, result: any, ...args: any[]) =>
    dll.declare(name, ctypes.winapi_abi, result, ...args);
  const createFile = define(
    "CreateFileW",
    ctypes.voidptr_t,
    ctypes.char16_t.ptr,
    ctypes.uint32_t,
    ctypes.uint32_t,
    ctypes.voidptr_t,
    ctypes.uint32_t,
    ctypes.uint32_t,
    ctypes.voidptr_t,
  );
  const closeHandle = define("CloseHandle", ctypes.int32_t, ctypes.voidptr_t);
  const control = define(
    "DeviceIoControl",
    ctypes.int32_t,
    ctypes.voidptr_t,
    ctypes.uint32_t,
    ctypes.voidptr_t,
    ctypes.uint32_t,
    ctypes.voidptr_t,
    ctypes.uint32_t,
    ctypes.uint32_t.ptr,
    ctypes.voidptr_t,
  );
  const removeDirectory = define(
    "RemoveDirectoryW",
    ctypes.int32_t,
    ctypes.char16_t.ptr,
  );
  const attributes = define(
    "GetFileAttributesW",
    ctypes.uint32_t,
    ctypes.char16_t.ptr,
  );
  const inside = (file: string) =>
    assert.isTrue(
      file
        .replaceAll("\\", "/")
        .toLowerCase()
        .startsWith(root.replaceAll("\\", "/").toLowerCase() + "/"),
      "junction operations must stay inside the isolated fixture root",
    );
  return {
    create(link: string, target: string) {
      inside(link);
      inside(target);
      assert.match(target, /^[A-Za-z]:\\/);
      const substitute = "\\??\\" + target,
        printed = target;
      const substituteBytes = substitute.length * 2,
        printedBytes = printed.length * 2;
      const size = 16 + substituteBytes + 2 + printedBytes + 2;
      const buffer = new Uint8Array(size),
        view = new DataView(buffer.buffer);
      view.setUint32(0, 0xa0000003, true); // IO_REPARSE_TAG_MOUNT_POINT
      view.setUint16(4, size - 8, true);
      view.setUint16(8, 0, true);
      view.setUint16(10, substituteBytes, true);
      view.setUint16(12, substituteBytes + 2, true);
      view.setUint16(14, printedBytes, true);
      for (let i = 0; i < substitute.length; i++)
        view.setUint16(16 + 2 * i, substitute.charCodeAt(i), true);
      for (let i = 0; i < printed.length; i++)
        view.setUint16(
          18 + substituteBytes + 2 * i,
          printed.charCodeAt(i),
          true,
        );
      const native = ctypes.uint8_t.array(size)(Array.from(buffer));
      const handle = createFile(link, 0x40000000, 7, null, 3, 0x02200000, null);
      assert.notEqual(
        ctypes.cast(handle, ctypes.intptr_t).value.toString(),
        "-1",
        "open junction directory: " + ctypes.winLastError,
      );
      try {
        const written = ctypes.uint32_t();
        assert.notEqual(
          control(
            handle,
            0x000900a4,
            native.address(),
            size,
            null,
            0,
            written.address(),
            null,
          ),
          0,
          "set junction: " + ctypes.winLastError,
        );
      } finally {
        closeHandle(handle);
      }
      assert.isTrue(
        (attributes(link) & 0x400) !== 0,
        "a real reparse point was created",
      );
    },
    remove(link: string) {
      inside(link);
      assert.notEqual(
        removeDirectory(link),
        0,
        "remove junction only: " + ctypes.winLastError,
      );
    },
    close() {
      dll.close();
    },
  };
}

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
        ChromeUtils,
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

  it("refuses a real Windows directory junction before touching its target", async function () {
    if (!Zotero.isWin) this.skip();
    const dataDir = Zotero.DataDirectory.dir;
    assert.include(dataDir.replaceAll("\\", "/"), "/.scaffold/test/data");
    const dir = await IOUtils.createUniqueDirectory(
      dataDir,
      "pair-release-junction-test",
    );
    const link = PathUtils.join(dir, "pdf2zh-local", "server-4.1.8-on1");
    const target = PathUtils.join(dir, "junction-target");
    const sentinel = PathUtils.join(target, "index.html");
    const native = junctionTools(dir);
    let linked = false;
    try {
      await IOUtils.makeDirectory(link, { createAncestors: true });
      linked = true;
      await IOUtils.makeDirectory(target);
      await IOUtils.writeUTF8(PathUtils.join(target, ".ready-v1"), "4.1.8-on1");
      await IOUtils.writeUTF8(sentinel, "junction target must stay unchanged");
      native.create(link, target);
      const { AddonManager } = ChromeUtils.importESModule(
        "resource://gre/modules/AddonManager.sys.mjs",
      );
      const installed = await AddonManager.getAddonByID(config.addonID);
      const mockZotero = Object.create(Zotero);
      Object.defineProperty(mockZotero, "DataDirectory", { value: { dir } });
      const context: any = {
        Zotero: mockZotero,
        ChromeUtils,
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
      let error = "";
      try {
        await context.PDF2zhOnDemand.prepare();
      } catch (e) {
        error = String(e);
      }
      assert.include(error, "目录联接");
      assert.equal(
        await IOUtils.readUTF8(sentinel),
        "junction target must stay unchanged",
      );
      assert.sameMembers(
        (await IOUtils.getChildren(target)).map((p) => PathUtils.filename(p)),
        [".ready-v1", "index.html"],
      );
    } finally {
      // RemoveDirectoryW removes the junction entry itself, never its target.
      // If that fails, preserve the fixture rather than recurse through a link.
      try {
        if (linked) native.remove(link);
      } finally {
        native.close();
      }
      assert.isTrue(
        dir
          .replaceAll("\\", "/")
          .startsWith(dataDir.replaceAll("\\", "/") + "/"),
      );
      await IOUtils.remove(dir, { recursive: true });
    }
  });
});
