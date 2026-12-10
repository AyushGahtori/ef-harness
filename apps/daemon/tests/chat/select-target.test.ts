// covers: AREA-DAEMON-FEAT — chat target selection picks the canvas node or the project
import { describe, expect, it } from "vitest";
import { describeSelectTarget, readSelectTarget, withSelectTarget } from "../../src/chat/select-target.js";

describe("readSelectTarget: the Canvas or Preview target the window sends with chat.send", () => {
  it("reads a canvas node with its file and line, and a preview element with its selector and route", () => {
    expect(readSelectTarget({ kind: "canvas_node", id: "n-7", label: "Postgres service", filePath: "db/schema.sql", line: 12 })).toEqual({
      kind: "canvas_node",
      id: "n-7",
      label: "Postgres service",
      filePath: "db/schema.sql",
      line: 12,
    });
    expect(readSelectTarget({ kind: "preview_element", id: "main > a", label: "Docs", selector: "main > a", route: "/docs" })).toEqual({
      kind: "preview_element",
      id: "main > a",
      label: "Docs",
      selector: "main > a",
      route: "/docs",
    });
  });

  it("drops a malformed target without failing: missing parts, unknown kinds, a preview with no selector", () => {
    expect(readSelectTarget(undefined)).toBeNull();
    expect(readSelectTarget("node")).toBeNull();
    expect(readSelectTarget({ kind: "terminal", id: "x", label: "x" })).toBeNull();
    expect(readSelectTarget({ kind: "canvas_node", label: "x" })).toBeNull();
    expect(readSelectTarget({ kind: "preview_element", id: "a", label: "x" })).toBeNull();
  });

  it("drops a malformed optional place (a negative line, a non-string file) and keeps the target", () => {
    expect(readSelectTarget({ kind: "canvas_node", id: "n-1", label: "Cache", line: -2, filePath: 9 })).toEqual({
      kind: "canvas_node",
      id: "n-1",
      label: "Cache",
    });
  });
});

describe("describeSelectTarget and withSelectTarget: the line the model reads", () => {
  it("names a canvas node by its label and id, and its file when known", () => {
    expect(describeSelectTarget({ kind: "canvas_node", id: "n-7", label: "Postgres service", filePath: "db/schema.sql", line: 12 })).toBe(
      'Canvas node "Postgres service" (id n-7) in db/schema.sql:12',
    );
  });

  it("names a preview element by its label, selector and route", () => {
    expect(describeSelectTarget({ kind: "preview_element", id: "main > a", label: "Docs", selector: "main > a", route: "/docs" })).toBe(
      'Preview element "Docs" (selector main > a, route /docs)',
    );
  });

  it("appends the target after the text, the same way attachments are named", () => {
    const target = { kind: "canvas_node" as const, id: "n-7", label: "Postgres", filePath: "db/schema.sql" };
    expect(withSelectTarget("make this use Postgres", target, 4_000)).toBe(
      'make this use Postgres\n[Talking about: Canvas node "Postgres" (id n-7) in db/schema.sql]',
    );
  });

  it("leaves the text whole when there is no target, and cuts only the text when a long one needs room for the target", () => {
    expect(withSelectTarget("hello", null, 4_000)).toBe("hello");
    const target = { kind: "canvas_node" as const, id: "n-1", label: "Cache" };
    const longText = "x".repeat(4_000);
    const named = withSelectTarget(longText, target, 4_000);
    expect(named.length).toBe(4_000);
    expect(named.endsWith(']')).toBe(true);
    expect(named).toContain('[Talking about: Canvas node "Cache" (id n-1)]');
  });
});
