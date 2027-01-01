// covers: brand R18 (EF Center takes the app's colours), and its Reduce motion setting
import { describe, expect, it } from "vitest";
import { hostColorsCss, readStillMessage } from "../../renderer/src/app/embed.js";
import { EMBED_PRELOAD_CJS } from "../src/gui/preload.js";
import { HOST_COLOR_SOURCES, readHostColors } from "../src/gui/theme-colors.js";

describe("the app's colours in EF Center", () => {
  it("reads every colour the app sets and turns each one into an EF Center colour", () => {
    const colors = readHostColors(() => " #123456 ");
    expect(Object.keys(colors)).toEqual(Object.keys(HOST_COLOR_SOURCES));
    const css = hostColorsCss({ type: "ef-theme", theme: "dark", colors })!;
    for (const name of Object.keys(HOST_COLOR_SOURCES)) expect(css).toContain(`--efd-${name}: #123456 !important;`);
    expect(css).toContain(".swarm-root");
    expect(css).toContain("--ef-bg: #123456 !important;");
  });

  it("keeps the built-in colours when none are sent, and lets nothing but a colour into the style sheet", () => {
    expect(hostColorsCss({ type: "ef-theme", theme: "dark" })).toBeNull();
    expect(hostColorsCss({ type: "other", colors: { bg: "#000" } })).toBeNull();
    expect(hostColorsCss({ type: "ef-theme", theme: "dark", colors: { bg: "red} body {display:none", text: "url(x);" } })).toBeNull();
    expect(hostColorsCss({ type: "ef-theme", theme: "light", colors: { bg: "rgba(0, 0, 0, 0.5)" } })).toContain("--efd-bg: rgba(0, 0, 0, 0.5)");
  });
});

describe("the app's Reduce motion setting in EF Center", () => {
  it("reaches the page with the theme, through the plugin's own preload", () => {
    const handlers = new Map<string, (...args: unknown[]) => void>();
    const posted: unknown[] = [];
    const electron = { contextBridge: { exposeInMainWorld: () => undefined }, ipcRenderer: { on: (name: string, run: (...args: unknown[]) => void) => handlers.set(name, run), send: () => undefined } };
    const page = { location: { search: "" }, postMessage: (message: unknown) => posted.push(message), addEventListener: () => undefined };
    new Function("require", "window", EMBED_PRELOAD_CJS)(() => electron, page);
    handlers.get("ef-theme")!({}, "dark", { bg: "#000" }, true);
    handlers.get("ef-theme")!({}, "dark", { bg: "#000" }, false);
    handlers.get("ef-theme")!({}, "dark", { bg: "#000" }, undefined);
    expect(posted.map(readStillMessage)).toEqual([true, false, null]);
  });

  it("is not taken from any other message", () => {
    expect(readStillMessage({ type: "other", still: true })).toBeNull();
    expect(readStillMessage({ type: "ef-theme", theme: "dark", still: "yes" })).toBeNull();
  });
});
