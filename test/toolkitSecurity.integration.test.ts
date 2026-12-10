import { assert } from "chai";
import { config } from "../package.json";

function assertDeprecatedProtocolsInactive(stage: string) {
  const protocol = (Services.io.getProtocolHandler("zotero") as any)
    .wrappedJSObject;
  const extensions = protocol._extensions;
  assert.isFunction(protocol.getExtension);
  for (const uri of ["zotero://plugin", "zotero://ztoolkit-debug"]) {
    const descriptor = Object.getOwnPropertyDescriptor(extensions, uri);
    const handler = extensions[uri];
    // This only resolves the registered handler; it never opens a channel or
    // invokes an install/script action. It also catches an active prefix alias.
    const resolved = protocol.getExtension(uri + "/");
    const absent = handler === undefined || handler === null;
    const notResolved =
      resolved === false || resolved === undefined || resolved === null;
    // Zotero 10.0.10 itself defines non-enumerable, non-configurable getters
    // returning undefined for these names, with no-op setters to block old
    // addons. Property existence alone therefore does not imply registration.
    // Report only descriptor shape and booleans, never handler contents/prefs.
    Zotero.debug(
      "[PDF Pair protocol security] " +
        JSON.stringify({
          stage,
          uri,
          ownProperty: Boolean(descriptor),
          getter: typeof descriptor?.get === "function",
          setter: typeof descriptor?.set === "function",
          enumerable: descriptor?.enumerable,
          configurable: descriptor?.configurable,
          handlerAbsent: absent,
          dispatchInactive: notResolved,
        }),
    );
    assert.isTrue(absent, `${stage}: ${uri} must have no handler value`);
    assert.isTrue(notResolved, `${stage}: ${uri} must not resolve a handler`);
  }
}

describe("production toolkit security in a fresh Zotero process", function () {
  it("keeps menu, prompt and progress tools without registering installation or script URLs", async function () {
    assert.include(
      String(Zotero.DataDirectory.dir).replaceAll("\\", "/"),
      "/.scaffold/test/data",
    );
    // Use a freshly launched isolated process. Updating 1.0.0 in the same process
    // cannot safely remove shared handlers that another installed addon may use.
    assertDeprecatedProtocolsInactive("before UI exercises");
    const toolkit = (Zotero as any)[config.addonInstance].data.ztoolkit;
    const win = Zotero.getMainWindow();
    assert.isOk(win.document.getElementById(config.addonRef + "-pdf2zh"));
    assert.isOk(
      win.document.getElementById(config.addonRef + "-pdf2zh-settings"),
    );
    assert.isOk(
      toolkit.Prompt.prompt.promptNode,
      "command palette is initialized",
    );
    const id = "pdf-pair-security-fixture-command";
    toolkit.Prompt.register([{ id, name: id, callback: () => {} }]);
    try {
      assert.isTrue(toolkit.Prompt.commands.some((c: any) => c.id === id));
      assert.isTrue(toolkit.Prompt.prompt.commands.some((c: any) => c.id === id));
    } finally {
      toolkit.Prompt.unregister(id);
    }
    assert.isFalse(toolkit.Prompt.commands.some((c: any) => c.id === id));
    assert.isFalse(toolkit.Prompt.prompt.commands.some((c: any) => c.id === id));
    const progress = new toolkit.ProgressWindow("PDF Pair test", {
      closeOnClick: true,
    });
    try {
      progress
        .createLine({ text: "Isolated local security test", type: "success" })
        .show();
      await Zotero.Promise.delay(250);
    } finally {
      progress.close();
    }
    // Prompt/UI usage must not lazily recreate the removed bridges either.
    void toolkit.basicOptions.debug;
    assertDeprecatedProtocolsInactive("after UI exercises");
  });
});
