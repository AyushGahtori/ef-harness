import { describe, expect, it } from "vitest";
import type { SelectTarget } from "../src/chat-target.js";
import {
  applySelectEvent,
  chatChipPillView,
  folderForProject,
  WindowChatTarget,
  type ChatTargetSync,
} from "../src/gui/chat-target-state.js";

/**
 * The index.tsx wiring of the chat chip (P1.3), through the pure helpers `index.tsx` calls: which folder an embed's
 * project belongs to, what the composer pill shows, and whether the chip shows in the session that holds the target.
 */

const canvasTarget: SelectTarget = { kind: "canvas_node", id: "n-7", label: "Postgres service" };
const previewTarget: SelectTarget = {
  kind: "preview_element",
  id: "main > button",
  label: "Sign in",
  selector: "main > button",
  route: "/login",
};

const statuses = [
  { projectId: "proj-1", directory: "/work/app" },
  { projectId: null, directory: "/work/notes" },
];

function syncStub(): ChatTargetSync {
  return { point: async () => undefined, clear: async () => undefined };
}

describe("folderForProject: which folder a pointed-at embed belongs to", () => {
  it("a project id maps to the folder of its status", () => {
    expect(folderForProject("proj-1", "/work/notes", statuses)).toBe("/work/app");
  });

  it("a project with no connected folder has no folder", () => {
    expect(folderForProject("proj-404", "/work/notes", statuses)).toBeUndefined();
  });

  it("an embed that follows the foreground (no project id) means the foreground session's folder", () => {
    expect(folderForProject(null, "/work/notes", statuses)).toBe("/work/notes");
    expect(folderForProject(null, undefined, statuses)).toBeUndefined();
  });
});

describe("chatChipPillView: the composer pill for a held target", () => {
  it("a Canvas node shows the dot-grid icon, the chip text, and the full label as its tooltip", () => {
    expect(chatChipPillView(canvasTarget)).toEqual({
      label: "Talking about: Postgres service",
      icon: "dot-grid",
      title: "Talking about: Postgres service",
    });
  });

  it("a Preview element shows the monitor icon", () => {
    expect(chatChipPillView(previewTarget).icon).toBe("monitor");
  });

  it("a long label is cut in the chip and kept whole in the tooltip", () => {
    const long = "x".repeat(120);
    const view = chatChipPillView({ ...canvasTarget, label: long });
    expect(view.label.length).toBeLessThan(long.length);
    expect(view.label.endsWith("…")).toBe(true);
    expect(view.title).toBe(`Talking about: ${long}`);
  });
});

describe("the chip in the session that holds its target (index.tsx show and the event handler)", () => {
  it("a Preview pick from an embed that follows the foreground shows only in that foreground folder", () => {
    const chatTarget = new WindowChatTarget(syncStub());
    const applied = applySelectEvent(
      chatTarget,
      (projectId) => folderForProject(projectId, "/work/notes", statuses),
      { projectId: null, target: previewTarget },
    );
    expect(applied).toBe(true);
    expect(chatTarget.shownFor("/work/notes", null)).toEqual(previewTarget);
    expect(chatTarget.shownFor("/work/app", "proj-1")).toBeNull();
  });

  it("a Canvas pick for a project shows in that project's folder, not in another session", () => {
    const chatTarget = new WindowChatTarget(syncStub());
    const applied = applySelectEvent(
      chatTarget,
      (projectId) => folderForProject(projectId, "/work/notes", statuses),
      { projectId: "proj-1", target: canvasTarget },
    );
    expect(applied).toBe(true);
    expect(chatTarget.shownFor("/work/app", "proj-1")).toEqual(canvasTarget);
    expect(chatTarget.shownFor("/work/notes", null)).toBeNull();
  });

  it("a pick for a project with no connected folder is not applied, so no chip shows", () => {
    const chatTarget = new WindowChatTarget(syncStub());
    const applied = applySelectEvent(
      chatTarget,
      (projectId) => folderForProject(projectId, "/work/notes", statuses),
      { projectId: "proj-404", target: previewTarget },
    );
    expect(applied).toBe(false);
    expect(chatTarget.shownFor("/work/notes", null)).toBeNull();
  });
});
