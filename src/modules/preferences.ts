import { getString } from "../utils/locale";

export function registerPreferences() {
  return Zotero.PreferencePanes.register({
    id: addon.data.config.addonRef + "-settings",
    pluginID: addon.data.config.addonID,
    src: rootURI + "content/preferences.xhtml",
    label: getString("prefs-title"),
    image: `chrome://${addon.data.config.addonRef}/content/icons/pdf-pair.svg`,
  });
}
