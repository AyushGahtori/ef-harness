import { describe, expect, it } from "vitest";
import {
  ChatTargetStore,
  CHIP_LABEL_MAX,
  chatTargetChip,
  parseSelectTarget,
  readSelectMessage,
  shortLabel,
  type SelectTarget,
} from "../src/chat-target.js";
import { applySelectEvent, WindowChatTarget, type ChatTargetSync } from "../src/gui/chat-target-state.js";

const node = (id: string, label = `Node ${id}`): SelectTarget => ({ kind: "canvas_node", id, label });
const element = (selector: string, label = "Sign in"): SelectTarget => ({
  kind: "preview_element",
  id: selector,
  label,
  selector,
  route: "/login",
});

/** A sync that records every call in order and can be made to fail. */
function recordingSync(options: { readonly failPoint?: (target: SelectTarget) => boolean } = {}) {
  const calls: Array<{ op: "point" | "clear"; directory: string; target?: SelectTarget }> = [];
  const sync: ChatTargetSync = {
    point: async (directory, target) => {
      calls.push({ op: "point", directory, target });
      if (options.failPoint?.(target)) throw new Error("daemon refused");
    },
    clear: async (directory) => {
      calls.push({ op: "clear", directory });
    },
  };
  return { sync, calls };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

describe("parseSelectTarget (untrusted input from the page)", () => {
  it("accepts a canvas node and a preview element with their optional place", () => {
    expect(parseSelectTarget({ kind: "canvas_node", id: "n-7", label: "Postgres", filePath: "db/schema.sql", line: 12 })).toEqual({
      kind: "canvas_node",
      id: "n-7",
      label: "Postgres",
      filePath: "db/schema.sql",
      line: 12,
    });
    expect(parseSelectTarget({ kind: "preview_element", id: "div > button", label: "Sign in", selector: "div > button", route: "/login" })).toEqual({
      kind: "preview_element",
      id: "div > button",
      label: "Sign in",
      selector: "div > button",
      route: "/login",
    });
  });

  it("rejects an unknown kind, a missing id or label, and a preview without a selector", () => {
    expect(parseSelectTarget({ kind: "terminal", id: "x", label: "x" })).toBeNull();
    expect(parseSelectTarget({ kind: "canvas_node", label: "x" })).toBeNull();
    expect(parseSelectTarget({ kind: "canvas_node", id: "n", label: "   " })).toBeNull();
    expect(parseSelectTarget({ kind: "preview_element", id: "a", label: "x" })).toBeNull();
    expect(parseSelectTarget("not an object")).toBeNull();
  });

  it("drops a malformed optional field instead of rejecting the target, and strips control characters", () => {
    const parsed = parseSelectTarget({ kind: "canvas_node", id: "n-1", label: "Two\u0000lines\nhere", line: -3, filePath: 42 });
    expect(parsed).toEqual({ kind: "canvas_node", id: "n-1", label: "Two lines here" });
  });

  it("bounds long text to its limit rather than rejecting it", () => {
    const parsed = parseSelectTarget({ kind: "canvas_node", id: "n-1", label: "x".repeat(900) });
    expect(parsed?.label.length).toBe(200);
  });
});

describe("readSelectMessage (the preload's messages)", () => {
  it("reads a selection and a source-gone message, and nothing else", () => {
    expect(readSelectMessage({ op: "select", target: node("n-1", "Cache") })).toEqual({ op: "select", target: node("n-1", "Cache") });
    expect(readSelectMessage({ op: "gone", kind: "canvas_node", id: "n-1" })).toEqual({ op: "gone", kind: "canvas_node", id: "n-1" });
    expect(readSelectMessage({ op: "gone", kind: "terminal", id: "n-1" })).toBeNull();
    expect(readSelectMessage({ op: "select", target: { kind: "canvas_node" } })).toBeNull();
    expect(readSelectMessage({ op: "drag" })).toBeNull();
  });
});

describe("chip text", () => {
  it("shortens a long label for the chip and keeps the full label as the tooltip", () => {
    const long = "A".repeat(120);
    const chip = chatTargetChip(node("n-1", long));
    expect([...chip.label.replace("Talking about: ", "")].length).toBe(CHIP_LABEL_MAX);
    expect(chip.label.endsWith("…")).toBe(true);
    expect(chip.title).toBe(`Talking about: ${long}`);
    expect(chatTargetChip(element("a")).icon).toBe("preview_element");
  });

  it("leaves a short label whole", () => {
    expect(shortLabel("Postgres")).toBe("Postgres");
  });
});

describe("ChatTargetStore: one target, replaced and cleared", () => {
  it("holds one target; a newer selection replaces the older one; clear empties it", () => {
    const store = new ChatTargetStore();
    const seen: Array<SelectTarget | null> = [];
    store.subscribe(() => seen.push(store.current()));
    store.point(node("n-1", "Cache"));
    store.point(node("n-2", "Queue"));
    expect(store.current()).toEqual(node("n-2", "Queue"));
    store.clear();
    store.clear();
    expect(store.current()).toBeNull();
    expect(seen).toEqual([node("n-1", "Cache"), node("n-2", "Queue"), null]);
  });
});

describe("WindowChatTarget: the chip and the server's copy", () => {
  it("shows a selection in its folder and syncs it, in order", async () => {
    const { sync, calls } = recordingSync();
    const state = new WindowChatTarget(sync);
    state.point("/repo", "proj-1", node("n-1", "Cache"));
    expect(state.shownFor("/repo", "proj-1")).toEqual(node("n-1", "Cache"));
    await settle();
    expect(calls).toEqual([{ op: "point", directory: "/repo", target: node("n-1", "Cache") }]);
  });

  it("replaces the target: the newest selection is the one shown and the one synced", async () => {
    const { sync, calls } = recordingSync();
    const state = new WindowChatTarget(sync);
    state.point("/repo", "proj-1", node("n-1", "Cache"));
    state.point("/repo", "proj-1", element("div > a", "Docs"));
    expect(state.shownFor("/repo", "proj-1")).toEqual(element("div > a", "Docs"));
    await settle();
    expect(calls.map((call) => call.target?.id)).toEqual(["n-1", "div > a"]);
  });

  it("the × clears the held target and tells the server", async () => {
    const { sync, calls } = recordingSync();
    const state = new WindowChatTarget(sync);
    state.point("/repo", "proj-1", node("n-1"));
    state.clear();
    expect(state.shownFor("/repo", "proj-1")).toBeNull();
    await settle();
    expect(calls.at(-1)).toEqual({ op: "clear", directory: "/repo" });
  });

  it("a project switch drops the target held for the folder it leaves", async () => {
    const { sync, calls } = recordingSync();
    const state = new WindowChatTarget(sync);
    state.point("/repo-a", "proj-a", node("n-1"));
    state.switchTo("/repo-b");
    expect(state.shownFor("/repo-a", "proj-a")).toBeNull();
    await settle();
    expect(calls.at(-1)).toEqual({ op: "clear", directory: "/repo-a" });
  });

  it("switching to the same folder keeps the target", async () => {
    const { sync } = recordingSync();
    const state = new WindowChatTarget(sync);
    state.point("/repo", "proj-1", node("n-1"));
    state.switchTo("/repo");
    expect(state.shownFor("/repo", "proj-1")).toEqual(node("n-1"));
  });

  it("a target never shows in another project's session", () => {
    const { sync } = recordingSync();
    const state = new WindowChatTarget(sync);
    state.point("/repo", "proj-1", node("n-1"));
    expect(state.shownFor("/other", "proj-2")).toBeNull();
    expect(state.shownFor("/repo", "proj-2")).toBeNull();
    expect(state.shownFor(undefined, "proj-1")).toBeNull();
  });

  it("the source going away (a node removed from the Canvas) drops the target, only if it is that node", async () => {
    const { sync, calls } = recordingSync();
    const state = new WindowChatTarget(sync);
    state.point("/repo", "proj-1", node("n-1"));
    state.gone("proj-1", "canvas_node", "n-2");
    expect(state.shownFor("/repo", "proj-1")).toEqual(node("n-1"));
    state.gone("proj-1", "canvas_node", "n-1");
    expect(state.shownFor("/repo", "proj-1")).toBeNull();
    await settle();
    expect(calls.at(-1)).toEqual({ op: "clear", directory: "/repo" });
  });

  it("a selection the server refuses shows no chip and raises nothing", async () => {
    const { sync } = recordingSync({ failPoint: () => true });
    const state = new WindowChatTarget(sync);
    state.point("/repo", "proj-1", node("n-1"));
    await settle();
    expect(state.shownFor("/repo", "proj-1")).toBeNull();
  });

  it("a refused selection does not drop a newer one that replaced it", async () => {
    const { sync } = recordingSync({ failPoint: (target) => target.id === "n-1" });
    const state = new WindowChatTarget(sync);
    state.point("/repo", "proj-1", node("n-1"));
    state.point("/repo", "proj-1", node("n-2"));
    await settle();
    expect(state.shownFor("/repo", "proj-1")).toEqual(node("n-2"));
  });
});

describe("applySelectEvent: a Preview with no connected folder shows nothing and raises nothing", () => {
  it("shows a Preview element for a connected project", () => {
    const { sync } = recordingSync();
    const state = new WindowChatTarget(sync);
    const applied = applySelectEvent(state, (projectId) => (projectId === "proj-1" ? "/repo" : undefined), {
      projectId: "proj-1",
      target: { kind: "preview_element", id: "div > a", label: "Docs", selector: "div > a", route: "/docs" },
    });
    expect(applied).toBe(true);
    expect(state.shownFor("/repo", "proj-1")).toMatchObject({ kind: "preview_element", selector: "div > a" });
  });

  it("with no folder for the project (the daemon is not connected), nothing shows and no error is thrown", () => {
    const { sync, calls } = recordingSync();
    const state = new WindowChatTarget(sync);
    expect(() =>
      applySelectEvent(state, () => undefined, {
        projectId: "proj-9",
        target: { kind: "preview_element", id: "a", label: "x", selector: "a" },
      }),
    ).not.toThrow();
    expect(state.shownFor("/repo", "proj-9")).toBeNull();
    expect(calls).toEqual([]);
  });

  it("a malformed target is ignored", () => {
    const { sync, calls } = recordingSync();
    const state = new WindowChatTarget(sync);
    expect(applySelectEvent(state, () => "/repo", { projectId: "proj-1", target: { kind: "preview_element", id: "a", label: "x" } })).toBe(false);
    expect(calls).toEqual([]);
  });
});
