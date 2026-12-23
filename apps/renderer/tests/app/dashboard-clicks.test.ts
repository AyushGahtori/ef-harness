// covers: a press inside the React dashboard is not run a second time by the page, so "are you sure" holds
import { afterEach, describe, expect, it, vi } from "vitest";
import { bindProductPage } from "../../src/app/bind-page.js";

class Node_ {
  parentElement: Element_ | null = null;
}
class Element_ extends Node_ {
  constructor(private readonly attributes: Record<string, string> = {}) {
    super();
  }
  hasAttribute(name: string): boolean {
    return name in this.attributes;
  }
  getAttribute(name: string): string | null {
    return this.attributes[name] ?? null;
  }
  closest(selector: string): Element_ | null {
    return selector === "[data-command]" && this.hasAttribute("data-command") ? this : null;
  }
}

afterEach(() => vi.unstubAllGlobals());

function page() {
  vi.stubGlobal("Node", Node_);
  vi.stubGlobal("Element", Element_);
  for (const name of ["HTMLElement", "HTMLInputElement", "HTMLSelectElement", "HTMLTextAreaElement"]) vi.stubGlobal(name, class {});
  vi.stubGlobal("HTMLButtonElement", class {});
  vi.stubGlobal("window", { addEventListener: () => {} });
  const listeners = new Map<string, (event: unknown) => void>();
  const root = {
    innerHTML: "",
    addEventListener: (type: string, listener: (event: unknown) => void) => void listeners.set(type, listener),
    querySelector: () => null,
  };
  const activate = vi.fn();
  const shell = { renderHtml: () => "", activate, daemon: { subscribe: () => () => {} } };
  const live = { sentMethods: [], snapshotApplied: false, subscribeStatus: "pending", onRpcResult: null };
  bindProductPage(root as never, { shell: shell as never, live, update: null });
  const click = (target: Element_, path: readonly Element_[]) => listeners.get("click")!({ target, composedPath: () => path });
  return { activate, click };
}

describe("presses in the dashboard", () => {
  it("leaves a dashboard button to React and still runs a button outside it", () => {
    const { activate, click } = page();
    const dashboard = new Element_({ "data-ef-dashboard": "true" });
    const inside = new Element_({ "data-command": "control:quick.undo {}" });
    click(inside, [inside, dashboard]);
    expect(activate).not.toHaveBeenCalled();

    const outside = new Element_({ "data-command": "pause" });
    click(outside, [outside]);
    expect(activate).toHaveBeenCalledWith("pause");
  });
});
