// covers: brand R18 (EF Center takes the app's colours), R30 (coding tool wording), and undo's feature names
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { EMBED_PRELOAD_CJS } from "../../../opencode-plugin/src/gui/preload.js";
import { HOST_COLOR_SOURCES, readHostColors } from "../../../opencode-plugin/src/gui/theme-colors.js";
import { hostColorsCss, readStillMessage } from "../../src/app/embed.js";
import { RUNTIME_NAMES } from "../../src/dashboard/runtime-status.js";
import { UndoCard } from "../../src/dashboard/UndoCard.js";
import { ManualClock } from "../../src/shell/clock.js";
import { createDaemonSnapshot, DaemonStore } from "../../src/shell/daemon-store.js";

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

describe("words", () => {
  it("calls the separate program OpenCode (coding tool)", () => {
    expect(RUNTIME_NAMES.opencode).toBe("OpenCode (coding tool)");
  });

  it("lists features to undo by name, not by internal id", () => {
    const store = new DaemonStore({
      clock: new ManualClock(),
      initial: createDaemonSnapshot({
        plan: { features: [{ id: "F-Core", title: "Task list", dependsOn: [] }], tasks: [], exportedFiles: [] } as never,
        replies: {
          "undo.list": {
            projectId: "",
            body: {
              features: [
                { featureId: "F-Core", title: "F-Core", undoable: true, reason: null },
                { featureId: "F-sign-in", title: "F-sign-in", undoable: false, reason: "not merged yet" },
              ],
            },
          },
        },
      } as never),
    });
    // The words on screen only: button markup may carry the id it sends.
    const html = renderToStaticMarkup(createElement(UndoCard, { view: store.view(), onCommand: () => {} })).replace(/<[^>]*>/g, " ");
    expect(html).toContain("Task list");
    expect(html).toContain("Sign in");
    expect(html).not.toContain("F-Core");
    expect(html).not.toContain("F-sign-in");
  });

  it("never shows a generated id as a feature's name", () => {
    const store = new DaemonStore({
      clock: new ManualClock(),
      initial: createDaemonSnapshot({
        replies: { "undo.list": { projectId: "", body: { features: [{ featureId: "F-9c1f04ab7d", title: "F-9c1f04ab7d", undoable: true, reason: null }] } } },
      } as never),
    });
    const html = renderToStaticMarkup(createElement(UndoCard, { view: store.view(), onCommand: () => {} })).replace(/<[^>]*>/g, " ");
    expect(html).toContain("A feature without a name");
    expect(html).not.toContain("9c1f04ab7d");
  });
});

describe("the next update's note", () => {
  it("says EF Harness has a new look and that projects are safe (R32)", () => {
    const changelog = readFileSync(new URL("../../../../changelog.json", import.meta.url), "utf8");
    expect(changelog).toContain("EF Harness has a new look");
    expect(changelog).toContain("Your projects and settings are the same.");
  });
});
