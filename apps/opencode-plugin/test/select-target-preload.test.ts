import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EMBED_CHANNELS, EMBED_PRELOAD_CJS } from "../src/gui/preload.js";
import { useTestClock } from "@ef-harness/test-kit/clock.js";
import { repoRoot } from "@ef-harness/test-kit";

/**
 * Runs the embed preload against a small fake DOM: the Canvas node markup of `canvas-node-component.ts` (an icon and the
 * label as separate text nodes, inside a `data-node-id` element), a document that records its listeners, and an
 * `ipcRenderer` that records sends. The preload's own code runs unchanged. The Preview's pick does not come through the
 * embed preload: `preview-pick.test.ts` covers that path.
 */

interface FakeText {
  readonly nodeType: 3;
  readonly textContent: string;
}

interface FakeEl {
  readonly nodeType: 1;
  readonly attrs: Record<string, string>;
  readonly childNodes: Array<FakeEl | FakeText>;
  parentElement: FakeEl | null;
  readonly firstElementChild: FakeEl | null;
  readonly lastChild: FakeEl | FakeText | null;
  readonly textContent: string;
  hasAttribute(name: string): boolean;
  getAttribute(name: string): string | null;
}

function text(value: string): FakeText {
  return { nodeType: 3, textContent: value };
}

function element(attrs: Record<string, string>, children: Array<FakeEl | FakeText> = []): FakeEl {
  const el: FakeEl = {
    nodeType: 1,
    attrs,
    childNodes: children,
    parentElement: null,
    get firstElementChild() {
      return (children.find((child): child is FakeEl => child.nodeType === 1) as FakeEl | undefined) ?? null;
    },
    get lastChild() {
      return children.length > 0 ? (children[children.length - 1] ?? null) : null;
    },
    get textContent() {
      return children.map((child) => child.textContent).join("");
    },
    hasAttribute: (name) => Object.prototype.hasOwnProperty.call(attrs, name),
    getAttribute: (name) => (Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] ?? null : null),
  } as FakeEl;
  for (const child of children) if (child.nodeType === 1) child.parentElement = el;
  return el;
}

/**
 * A Canvas node as the renderer draws it: `div[data-node-id]` > `div` > [icon text, label text]. `extra` carries the
 * `data-file` and `data-line` attributes when the node knows them.
 */
function canvasNode(id: string, label: string, extra: Record<string, string> = {}): FakeEl {
  const head = element({}, [text("◆"), text(label)]);
  return element({ "data-node-id": id, "data-kind": "service", "aria-label": `${label} planned node`, ...extra }, [head]);
}

interface Harness {
  /** Every message the preload sent, on any channel. Read it through `sentSince`. */
  readonly sent: Array<{ channel: string; message: unknown }>;
  readonly fire: (type: string, event: unknown) => void;
  readonly present: Set<FakeEl>;
  readonly observerCallbacks: Array<() => void>;
}

function runPreload(search: string): Harness {
  const sent: Array<{ channel: string; message: unknown }> = [];
  const listeners = new Map<string, Array<(event: unknown) => void>>();
  const present = new Set<FakeEl>();
  const observerCallbacks: Array<() => void> = [];

  const document = {
    addEventListener(type: string, listener: (event: unknown) => void) {
      listeners.set(type, [...(listeners.get(type) ?? []), listener]);
    },
    querySelectorAll(selector: string): FakeEl[] {
      if (selector !== "[data-node-id]") return [];
      return [...present].filter((el) => el.hasAttribute("data-node-id"));
    },
  };
  class FakeMutationObserver {
    constructor(private readonly callback: () => void) {
      observerCallbacks.push(callback);
    }
    observe(): void {
      // The fake DOM tells the test when a mutation happened: see `observerCallbacks`.
    }
  }
  const ipcRenderer = {
    on: () => undefined,
    send: (channel: string, message: unknown) => {
      sent.push({ channel, message });
    },
  };
  const electron = { contextBridge: { exposeInMainWorld: () => undefined }, ipcRenderer };
  const windowLike = { location: { search }, postMessage: () => undefined };

  const run = new Function(
    "require",
    "window",
    "document",
    "MutationObserver",
    "URLSearchParams",
    "setTimeout",
    EMBED_PRELOAD_CJS,
  );
  run((name: string) => {
    if (name !== "electron") throw new Error(`unexpected require ${name}`);
    return electron;
  }, windowLike, document, FakeMutationObserver, URLSearchParams, setTimeout);

  return {
    sent,
    fire: (type, event) => {
      for (const listener of listeners.get(type) ?? []) listener(event);
    },
    present,
    observerCallbacks,
  } as Harness;
}

/** The select-target messages sent so far, read at the time of the call (sends happen after `runPreload` returns). */
function sentSince(harness: Harness): Array<{ channel: string; message: unknown }> {
  return harness.sent.filter((entry) => entry.channel === EMBED_CHANNELS.selectTarget);
}

beforeEach(() => {
  useTestClock();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("Canvas pointing (the embed preload)", () => {
  it("a click on a node sends its id and its own label (not the aria label)", () => {
    const harness = runPreload("?embed=1&tab=canvas&project=proj-1");
    const node = canvasNode("n-7", "Postgres service");
    harness.present.add(node);
    harness.fire("click", { target: node.firstElementChild ?? node });
    expect(sentSince(harness)).toEqual([
      { channel: "ef-select-target", message: { op: "select", target: { kind: "canvas_node", id: "n-7", label: "Postgres service" } } },
    ]);
  });

  it("a node whose markup names its file and line sends them with the target", () => {
    const harness = runPreload("?embed=1&tab=canvas&project=proj-1");
    const node = canvasNode("n-7", "Postgres service", { "data-file": "db/schema.sql", "data-line": "12" });
    harness.present.add(node);
    harness.fire("click", { target: node });
    expect(sentSince(harness)).toEqual([
      {
        channel: "ef-select-target",
        message: {
          op: "select",
          target: { kind: "canvas_node", id: "n-7", label: "Postgres service", filePath: "db/schema.sql", line: 12 },
        },
      },
    ]);
  });

  it("a node with a file but no usable line sends the file only, with no line", () => {
    const harness = runPreload("?embed=1&tab=canvas");
    const node = canvasNode("n-8", "Cache", { "data-file": "src/cache.ts", "data-line": "0" });
    harness.present.add(node);
    harness.fire("click", { target: node });
    const target = (sentSince(harness)[0]?.message as { target: Record<string, unknown> }).target;
    expect(target).toEqual({ kind: "canvas_node", id: "n-8", label: "Cache", filePath: "src/cache.ts" });
    expect("line" in target).toBe(false);
  });

  it("a node with a line but no file sends no place at all", () => {
    const harness = runPreload("?embed=1&tab=canvas");
    const node = canvasNode("n-9", "Cache", { "data-line": "12" });
    harness.present.add(node);
    harness.fire("click", { target: node });
    const target = (sentSince(harness)[0]?.message as { target: Record<string, unknown> }).target;
    expect("filePath" in target).toBe(false);
    expect("line" in target).toBe(false);
  });

  it("a click on the page outside any node sends nothing", () => {
    const harness = runPreload("?embed=1&tab=canvas");
    harness.fire("click", { target: element({ class: "toolbar" }, [text("Zoom")]) });
    expect(sentSince(harness)).toEqual([]);
  });

  it("a click on a node in another panel sends nothing (only the Canvas listens for nodes)", () => {
    const harness = runPreload("?embed=1&tab=office");
    const node = canvasNode("n-1", "Cache");
    harness.present.add(node);
    harness.fire("click", { target: node });
    expect(sentSince(harness)).toEqual([]);
  });

  it("a node that leaves the page and does not come back within 1.5 s sends a gone message", () => {
    const harness = runPreload("?embed=1&tab=canvas");
    const node = canvasNode("n-1", "Cache");
    harness.present.add(node);
    harness.fire("click", { target: node });
    harness.present.delete(node);
    harness.observerCallbacks[0]?.();
    vi.advanceTimersByTime(1_500);
    expect(sentSince(harness).at(-1)?.message).toEqual({ op: "gone", kind: "canvas_node", id: "n-1" });
  });

  it("a node that is re-rendered within the grace period is not reported gone", () => {
    const harness = runPreload("?embed=1&tab=canvas");
    const node = canvasNode("n-1", "Cache");
    harness.present.add(node);
    harness.fire("click", { target: node });
    harness.present.delete(node);
    harness.observerCallbacks[0]?.();
    vi.advanceTimersByTime(500);
    harness.present.add(canvasNode("n-1", "Cache"));
    vi.advanceTimersByTime(2_000);
    expect(sentSince(harness).map((entry) => (entry.message as { op: string }).op)).toEqual(["select"]);
  });
});

describe("Preview pointing is not in the embed preload", () => {
  it("the Preview panel's embed sends nothing for an ipc-message: its pick goes through the guest preload", () => {
    const harness = runPreload("?embed=1&tab=preview&project=proj-1");
    harness.fire("ipc-message", {
      args: [{ type: "ef-pick-result", gesture: "click", domPath: "main > a.docs", route: "/docs", name: "Docs" }],
    });
    harness.fire("click", { target: canvasNode("n-2", "Cache") });
    expect(sentSince(harness)).toEqual([]);
  });
});
