import { registerPreferences } from "./modules/preferences";
import { SplitViewFactory } from "./modules/splitView";
import { PDF2zhTranslation } from "./modules/pdf2zh";
import { YoudaoIntegration } from "./modules/youdao";
import { initLocale } from "./utils/locale";
import { registerPrefsScripts } from "./modules/preferenceScript";
import { createZToolkit } from "./utils/ztoolkit";

async function onStartup() {
  await Promise.all([
    Zotero.initializationPromise,
    Zotero.unlockPromise,
    Zotero.uiReadyPromise,
  ]);

  initLocale();

  // Used by the isolated test harness; no library operations run automatically.
  addon.api = {
    splitView: SplitViewFactory,
    youdao: YoudaoIntegration,
    pdf2zh: PDF2zhTranslation,
  };

  SplitViewFactory.registerContextMenu();
  SplitViewFactory.registerSessionRestore();
  SplitViewFactory.registerTabLookup();
  SplitViewFactory.registerPrefObservers();
  SplitViewFactory.registerSplitTabTitleItemNotifier();
  SplitViewFactory.registerPromptCommands();

  await registerPreferences();

  await Promise.all(
    Zotero.getMainWindows().map((win) => onMainWindowLoad(win)),
  );

  PDF2zhTranslation.register();
  try {
    await YoudaoIntegration.start();
  } catch (error) {
    Zotero.logError(error as Error);
  }

  // Mark initialized as true to confirm plugin loading status
  // outside of the plugin (e.g. scaffold testing process)
  addon.data.initialized = true;
}

async function onMainWindowLoad(_win: _ZoteroTypes.MainWindow): Promise<void> {
  // Create ztoolkit for every window
  addon.data.ztoolkit = createZToolkit();
}

async function onMainWindowUnload(win: Window): Promise<void> {
  // Clean up split-view resources when the main window is unloaded.
  // This prevents keeping references to DOM nodes and windows that
  // become "dead objects" after Zotero is closed and reopened.
  await YoudaoIntegration.stop();
  SplitViewFactory.unregisterAll();

  // Cleanup ztoolkit and any open dialog windows.
  ztoolkit.unregisterAll();
  addon.data.dialog?.window?.close();
}

async function onShutdown(): Promise<void> {
  await PDF2zhTranslation.stop();
  await YoudaoIntegration.stop();
  SplitViewFactory.unregisterAll();
  ztoolkit.unregisterAll();
  addon.data.dialog?.window?.close();
  // Remove addon object
  addon.data.alive = false;
  // @ts-expect-error - Plugin instance is not typed
  delete Zotero[addon.data.config.addonInstance];
}

/**
 * Dispatcher for Preference UI events.
 * @param type event type
 * @param data event data
 */
async function onPrefsEvent(type: string, data: { [key: string]: any }) {
  switch (type) {
    case "load":
      registerPrefsScripts(data.window);
      break;
    default:
      return;
  }
}

export default {
  onStartup,
  onShutdown,
  onMainWindowLoad,
  onMainWindowUnload,
  onPrefsEvent,
};
