import type { SettingsStore } from "./role-model-settings.js";

/** "Look things up on the web while planning", in global.db settings. On unless the person turned it off. */
export const WEB_LOOKUP_SETTING = "planning_web_lookup";
/** Set once the activity feed has said that a look-up runs. */
export const WEB_LOOKUP_TOLD_SETTING = "planning_web_lookup_told";

export function readWebLookUp(store: SettingsStore): boolean {
  return store.getSetting(WEB_LOOKUP_SETTING) !== "off";
}

/** `planning.web.set {on}`. */
export function writeWebLookUp(store: SettingsStore, on: unknown): void {
  if (typeof on !== "boolean") throw new Error("on must be true or false");
  store.setSetting(WEB_LOOKUP_SETTING, on ? "on" : "off");
}
