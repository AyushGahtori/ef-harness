import { describe, expect, it, vi } from "vitest";
import { pickerInjectionScript } from "../../src/preview/point-to-fix/injection-script.js";

/**
 * Runs the real picker injection script against a small fake DOM (a button inside a main element, in a webview guest
 * that is its own top frame). The script's click handler is what the person's pick does; the test checks where the
 * pick goes: through `window.__efPickSend` when the guest preload exposed it, else to the parent frame.
 */

interface FakeEl {
  tagName: string;
  innerText: string;
  outerHTML: string;
  parentElement: FakeEl | null;
  getAttribute(name: string): string | null;
  getBoundingClientRect(): { left: number; top: number; width: number; height: number };
}

function fakeElement(tagName: string, attrs: Record<string, string>, parent: FakeEl | null, text = ""): FakeEl {
  return {
    tagName,
    innerText: text,
    outerHTML: `<${tagName.toLowerCase()}>${text}</${tagName.toLowerCase()}>`,
    parentElement: parent,
    getAttribute: (name) => (Object.prototype.hasOwnProperty.call(attrs, name) ? (attrs[name] ?? null) : null),
    getBoundingClientRect: () => ({ left: 10, top: 20, width: 100, height: 30 }),
  };
}

function runInjection(withChannel: boolean) {
  const listeners = new Map<string, Array<(event: unknown) => void>>();
  const parentPost = vi.fn();
  const pickSend = vi.fn();
  const main = fakeElement("MAIN", {}, null);
  const button = fakeElement("BUTTON", { "data-ef-source": "src/App.tsx:12:4", "aria-label": "Sign in" }, main, "Docs");
  const document = {
    addEventListener(type: string, listener: (event: unknown) => void) {
      listeners.set(type, [...(listeners.get(type) ?? []), listener]);
    },
    elementFromPoint: () => button,
    documentElement: { getAttribute: () => null, className: "" },
    querySelectorAll: () => [],
  };
  const windowLike: Record<string, unknown> = {
    parent: { postMessage: parentPost },
    location: { pathname: "/docs" },
    innerWidth: 1280,
    getComputedStyle: () => new Proxy({}, { get: () => "" }),
    document,
  };
  if (withChannel) windowLike.__efPickSend = pickSend;
  const run = new Function("window", pickerInjectionScript("https://ef-preview.local"));
  run(windowLike);
  const fire = (type: string, event: unknown) => {
    for (const listener of listeners.get(type) ?? []) listener(event);
  };
  return { fire, button, parentPost, pickSend };
}

const clickOn = (button: FakeEl) => ({
  composedPath: () => [button],
  target: button,
  preventDefault: () => undefined,
  stopPropagation: () => undefined,
});

describe("the Preview's pick reaches the EF host (point-to-fix guest sender)", () => {
  it("a click pick is sent through window.__efPickSend, with its DOM path, text, route and source", () => {
    const { fire, button, pickSend, parentPost } = runInjection(true);
    fire("click", clickOn(button));
    expect(pickSend).toHaveBeenCalledTimes(1);
    const payload = pickSend.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(payload).toMatchObject({
      type: "ef-pick-result",
      gesture: "click",
      domPath: "main > button",
      text: "Docs",
      route: "/docs",
      source: "src/App.tsx:12:4",
      name: "Sign in",
    });
    expect(parentPost).not.toHaveBeenCalled();
  });

  it("hover is not a pick: it keeps the parent-frame route and never reaches the channel", () => {
    const { fire, parentPost, pickSend } = runInjection(true);
    fire("pointermove", { clientX: 15, clientY: 25 });
    expect(pickSend).not.toHaveBeenCalled();
    expect(parentPost).toHaveBeenCalledWith(expect.objectContaining({ gesture: "hover" }), "https://ef-preview.local");
  });

  it("with no channel (a page outside the EF guest preload) a click falls back to the parent frame as before", () => {
    const { fire, button, parentPost } = runInjection(false);
    fire("click", clickOn(button));
    expect(parentPost).toHaveBeenCalledWith(expect.objectContaining({ gesture: "click" }), "https://ef-preview.local");
  });

  it("escape still reports to the parent frame", () => {
    const { fire, parentPost, pickSend } = runInjection(true);
    fire("keydown", { key: "Escape" });
    expect(pickSend).not.toHaveBeenCalled();
    expect(parentPost).toHaveBeenCalledWith({ type: "ef-pick-result", gesture: "escape" }, "https://ef-preview.local");
  });
});
