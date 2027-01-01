// covers: brand R30 (coding tool wording), and undo's feature names
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { RUNTIME_NAMES } from "../../src/dashboard/runtime-status.js";
import { UndoCard } from "../../src/dashboard/UndoCard.js";
import { ManualClock } from "../../src/shell/clock.js";
import { createDaemonSnapshot, DaemonStore } from "../../src/shell/daemon-store.js";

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
