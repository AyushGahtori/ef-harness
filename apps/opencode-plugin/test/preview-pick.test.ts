import { describe, expect, it, vi } from "vitest";
import {
  enforceGuestPreferences,
  pickToSelectTarget,
  PREVIEW_PICK_CHANNEL,
  previewPickHandler,
  type PreviewOwner,
} from "../src/gui/preview-pick.js";
import { PREVIEW_GUEST_PRELOAD_CJS } from "../src/gui/preload.js";
import type { SelectTarget } from "../src/chat-target.js";

/**
 * The Preview's pick, from the guest page to the host embed (P1.3). The guest preload runs for real against a fake
 * `electron` (its `contextBridge` and `ipcRenderer` record what they are given), and the main part's `ipcMain` listener
 * is driven with the sender a webview guest has (its `hostWebContents` is the Preview embed).
 */

const clickPick = {
  type: "ef-pick-result",
  gesture: "click",
  source: "src/App.tsx:12:4",
  ancestorSources: [],
  role: "link",
  name: "Sign in",
  text: "Docs",
  domPath: "main > button",
  snippet: "<button>Docs</button>",
  box: { x: 10, y: 20, width: 100, height: 30 },
  styles: {},
  viewportWidth: 1280,
  route: "/docs",
  theme: "light",
  componentName: "button",
  fiberSource: null,
  cropRect: { x: 10, y: 20, width: 100, height: 30 },
};

const owners = new Map<number, PreviewOwner>([[7, { projectId: "proj-1", windowId: 3 }]]);
const expectedTarget: SelectTarget = {
  kind: "preview_element",
  id: "main > button",
  label: "Sign in",
  selector: "main > button",
  route: "/docs",
  filePath: "src/App.tsx",
  line: 12,
};

describe("pickToSelectTarget", () => {
  it("a click on an element becomes a preview_element target with its route, label and source", () => {
    expect(pickToSelectTarget(clickPick)).toEqual(expectedTarget);
  });

  it("the label is the accessible name, then the text, then the DOM path", () => {
    expect(pickToSelectTarget({ ...clickPick, name: "   " })?.label).toBe("Docs");
    expect(pickToSelectTarget({ ...clickPick, name: null, text: "" })?.label).toBe("main > button");
  });

  it("a source that does not parse gives no file and no line", () => {
    const target = pickToSelectTarget({ ...clickPick, source: "not a place" });
    expect(target).not.toBeNull();
    expect(target && "filePath" in target).toBe(false);
    expect(target && "line" in target).toBe(false);
  });

  it("a source line of 0 is dropped, and the file is kept", () => {
    const target = pickToSelectTarget({ ...clickPick, source: "src/App.tsx:0:4" });
    expect(target && "filePath" in target && target.filePath).toBe("src/App.tsx");
    expect(target && "line" in target).toBe(false);
  });

  it("the React fiber source is used when the element carries no data-ef-source", () => {
    const target = pickToSelectTarget({
      ...clickPick,
      source: null,
      fiberSource: { fileName: "src/Nav.tsx", lineNumber: 40, columnNumber: 2 },
    });
    expect(target && "filePath" in target && target.filePath).toBe("src/Nav.tsx");
    expect(target && "line" in target && target.line).toBe(40);
  });

  it("only a click is a selection: a hover, a drag gap or an escape is not", () => {
    expect(pickToSelectTarget({ ...clickPick, gesture: "hover" })).toBeNull();
    expect(pickToSelectTarget({ ...clickPick, gesture: "gap" })).toBeNull();
    expect(pickToSelectTarget({ type: "ef-pick-result", gesture: "escape" })).toBeNull();
  });

  it("anything that is not a pick result, or has no usable DOM path, is dropped", () => {
    expect(pickToSelectTarget("not a message")).toBeNull();
    expect(pickToSelectTarget(null)).toBeNull();
    expect(pickToSelectTarget({ ...clickPick, type: "something-else" })).toBeNull();
    expect(pickToSelectTarget({ ...clickPick, domPath: "" })).toBeNull();
    expect(pickToSelectTarget({ ...clickPick, domPath: 42 })).toBeNull();
  });
});

describe("enforceGuestPreferences", () => {
  it("overwrites a page's own asks: its preload, its isolation, its sandbox and its Node integration", () => {
    const asked = {
      preload: "/somewhere/else.js",
      contextIsolation: false,
      sandbox: false,
      nodeIntegration: true,
      nodeIntegrationInSubFrames: true,
    };
    enforceGuestPreferences(asked, "/profile/opencode-preview-guest-preload.cjs");
    expect(asked).toEqual({
      preload: "/profile/opencode-preview-guest-preload.cjs",
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
    });
  });
});

describe("previewPickHandler", () => {
  it("a pick from a guest whose host is a Preview embed reaches the owner's project and window", () => {
    const emit = vi.fn();
    const handler = previewPickHandler(owners, emit);
    handler({ sender: { hostWebContents: { id: 7 } } }, clickPick);
    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledWith({ projectId: "proj-1", windowId: 3 }, expectedTarget);
  });

  it("a pick from a guest with no host, or a host that is no Preview embed, is dropped", () => {
    const emit = vi.fn();
    const handler = previewPickHandler(owners, emit);
    handler({ sender: { hostWebContents: null } }, clickPick);
    handler({ sender: {} }, clickPick);
    handler({ sender: { hostWebContents: { id: 99 } } }, clickPick);
    expect(emit).not.toHaveBeenCalled();
  });

  it("an invalid pick from a Preview guest is dropped", () => {
    const emit = vi.fn();
    const handler = previewPickHandler(owners, emit);
    handler({ sender: { hostWebContents: { id: 7 } } }, { ...clickPick, gesture: "hover" });
    handler({ sender: { hostWebContents: { id: 7 } } }, "junk");
    expect(emit).not.toHaveBeenCalled();
  });
});

describe("the guest pick chain: guest preload -> ipcRenderer -> ipcMain -> selectTarget", () => {
  /** Runs the guest preload as Electron would, and returns what it exposed and what it sent. */
  function runGuestPreload(): { exposed: Record<string, unknown>; sent: Array<{ channel: string; message: unknown }> } {
    const exposed: Record<string, unknown> = {};
    const sent: Array<{ channel: string; message: unknown }> = [];
    const electron = {
      contextBridge: {
        exposeInMainWorld: (name: string, api: unknown) => {
          exposed[name] = api;
        },
      },
      ipcRenderer: {
        send: (channel: string, message: unknown) => {
          sent.push({ channel, message });
        },
      },
    };
    const run = new Function("require", PREVIEW_GUEST_PRELOAD_CJS);
    run((name: string) => {
      if (name !== "electron") throw new Error(`unexpected require ${name}`);
      return electron;
    });
    return { exposed, sent };
  }

  it("the guest preload exposes only __efPickSend, and calling it sends the pick on the pick channel", () => {
    const { exposed, sent } = runGuestPreload();
    expect(Object.keys(exposed)).toEqual(["__efPickSend"]);
    (exposed.__efPickSend as (pick: unknown) => void)(clickPick);
    expect(sent).toEqual([{ channel: PREVIEW_PICK_CHANNEL, message: clickPick }]);
  });

  it("a click pick from the guest page reaches the main listener as a selectTarget for its project and window", () => {
    const { exposed, sent } = runGuestPreload();
    const emit = vi.fn();
    // The fake ipcMain keeps the listener registered for the channel, as `main.ts` registers it.
    const ipcMainListeners = new Map<string, (event: { sender: { hostWebContents: { id: number } } }, raw: unknown) => void>();
    ipcMainListeners.set(PREVIEW_PICK_CHANNEL, previewPickHandler(owners, emit));

    (exposed.__efPickSend as (pick: unknown) => void)(clickPick);
    const [entry] = sent;
    expect(entry?.channel).toBe(PREVIEW_PICK_CHANNEL);
    ipcMainListeners.get(PREVIEW_PICK_CHANNEL)?.({ sender: { hostWebContents: { id: 7 } } }, entry?.message);

    expect(emit).toHaveBeenCalledWith({ projectId: "proj-1", windowId: 3 }, expectedTarget);
  });

  it("a hover the guest sends is still dropped by the main listener", () => {
    const { exposed, sent } = runGuestPreload();
    const emit = vi.fn();
    (exposed.__efPickSend as (pick: unknown) => void)({ ...clickPick, gesture: "hover" });
    previewPickHandler(owners, emit)({ sender: { hostWebContents: { id: 7 } } }, sent[0]?.message);
    expect(emit).not.toHaveBeenCalled();
  });

  it("a non-object sent through the guest function is not sent at all", () => {
    const { exposed, sent } = runGuestPreload();
    (exposed.__efPickSend as (pick: unknown) => void)("junk");
    (exposed.__efPickSend as (pick: unknown) => void)(null);
    expect(sent).toEqual([]);
  });
});
