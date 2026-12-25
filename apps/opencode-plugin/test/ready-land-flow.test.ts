import path from "node:path";
// covers: AREA-LANDING — a live finished build opens one card; its buttons land and run; a replayed one opens nothing
import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import { ActionForms } from "../src/server/action-forms.js";
import type { HarnessdClient } from "../src/server/harnessd/client.js";
import { milestoneFor } from "../src/server/progress.js";
import { ReadyLandFlow } from "../src/server/ready-land-flow.js";

interface Card {
  readonly id: string;
  readonly title: string;
  readonly text: string;
  readonly options: readonly string[];
}

function harness(answers: Readonly<Record<string, unknown>> = {}) {
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  const client = Object.assign(new EventEmitter(), {
    catchingUp: false,
    call: async (method: string, params: Record<string, unknown>) => {
      calls.push({ method, params });
      const replies: Record<string, unknown> = {
        "landing.preflight": { unlandedCommits: 2, path: "A", targetBranch: "main" },
        "landing.execute": { ok: true, targetBranch: "main" },
        "preview.start": { state: "running", url: "http://127.0.0.1:3000/" },
        ...answers,
      };
      return replies[method];
    },
  });
  const cards: Card[] = [];
  const said: string[] = [];
  const panels: string[] = [];
  const forms = new ActionForms(
    {
      create: async (input) => {
        const field = (input.fields as { description: string; options: { value: string }[] }[])[0]!;
        const card = { id: `frm_${String(cards.length)}`, title: String(input.title), text: field.description, options: field.options.map((o) => o.value) };
        cards.push(card);
        return { id: card.id };
      },
    },
    () => undefined,
    async (_session, message) => void said.push(message),
  );
  const flow = new ReadyLandFlow({
    client: client as unknown as HarnessdClient,
    forms,
    log: () => undefined,
    directory: "C:/work/shop",
    say: async (_session, text) => void said.push(text),
    sessions: () => ["ses_1"],
    accepts: () => true,
    openPanel: (panel) => void panels.push(panel),
  });
  flow.start();
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setImmediate(resolve));
  };
  return {
    client,
    calls,
    cards,
    said,
    panels,
    flow,
    emit: async (seq: number, type: string, payload: Record<string, unknown>) => {
      client.emit("event", { seq, type, payload });
      await settle();
    },
    answer: async (card: Card, decision: string) => {
      await forms.onOpenCodeEvent({ type: "form.replied", data: { id: card.id, answer: { decision } } });
      await settle();
    },
  };
}

const DONE = { status: "completed", readyToLand: true, acceptedTaskIds: ["T-1", "T-2"], failedTaskIds: [], finalAudit: { ran: true }, totalSpentUsd: 1.5, hasRunCommand: true };

describe("the ready card", () => {
  it("a finished build opens one card; 'put it in my folder and run it' lands, starts and opens Preview", async () => {
    const h = harness();
    await h.emit(10, "build.completed", DONE);
    await h.emit(10, "build.completed", DONE);
    expect(h.cards).toHaveLength(1);
    expect(h.cards[0]!.title).toBe("Your app is ready");
    expect(h.cards[0]!.text).toContain("2 tasks accepted, 0 failed. Final check: passed. Spent so far: $1.50.");
    expect(h.cards[0]!.options).toEqual(["land_and_run", "land_only", "run_only", "keep_branch"]);
    expect(h.calls).toEqual([]);

    await h.answer(h.cards[0]!, "land_and_run");

    expect(h.calls.map((call) => call.method)).toEqual(["landing.preflight", "landing.execute", "preview.start"]);
    expect(h.panels).toEqual(["preview"]);
    expect(h.said.join("\n")).toContain("running at http://127.0.0.1:3000/");
  });

  it("says how the owner starts the app themselves, and that Preview stays on this computer", async () => {
    const h = harness();
    await h.emit(10, "build.completed", { ...DONE, useCommand: "pnpm run start" });
    const said = JSON.stringify(h.cards[0]);
    expect(said).toContain("pnpm run start");
    expect(said).toContain("this computer only");
  });

  it("says what the browser saw, or why it did not look, with the pictures' folder at the end", async () => {
    const h = harness();
    const shot = (viewport: number, ok: boolean) => ({ route: "/", viewport, path: path.join("shots", "run-1", `home-${viewport}.png`), ok });
    await h.emit(10, "build.completed", { ...DONE, finalAudit: { ran: true, layerB: { ran: true, skipped: false }, routesChecked: 1, screenshots: [shot(1440, true), shot(375, false)] } });
    await h.emit(11, "build.completed", { ...DONE, finalAudit: { ran: true, layerB: { ran: false, skipped: true, reason: "the app's packages are not installed" } } });

    expect(h.cards[0]!.text).toContain("Opened 1 page in a real browser at desktop and phone width: 1 screenshot shows problems.");
    expect(h.cards[0]!.text.endsWith(`Screenshots: ${path.join("shots", "run-1")}`)).toBe(true);
    expect(h.cards[1]!.text).toContain("Screens were not checked: the app's packages are not installed.");
  });

  it("a replayed, stopped or unfinished build opens no card", async () => {
    const h = harness();
    h.client.catchingUp = true;
    await h.emit(3, "build.completed", DONE);
    h.client.catchingUp = false;
    await h.emit(4, "build.completed", { ...DONE, status: "stopped", readyToLand: false });
    expect(h.cards).toEqual([]);
  });

  it("failed tasks are named with their reason, and no run button shows without a run command", async () => {
    const h = harness();
    await h.emit(1, "build.task_failed", { taskId: "T-3", reason: "empty_candidate_diff" });
    await h.emit(2, "build.completed", { ...DONE, status: "failed", failedTaskIds: ["T-3"], hasRunCommand: false, finalAudit: { ran: false } });
    expect(h.cards[0]!.title).toBe("Build finished with issues");
    expect(h.cards[0]!.text).toContain("Failed: T-3: The model changed no files. Try again, or choose a stronger model.");
    expect(h.cards[0]!.options).toEqual(["land_only", "keep_branch"]);
  });

  it("'just run it' and 'not now' change nothing in the folder", async () => {
    const h = harness();
    await h.emit(1, "build.completed", DONE);
    await h.answer(h.cards[0]!, "run_only");
    await h.emit(2, "build.completed", DONE);
    await h.answer(h.cards[1]!, "keep_branch");
    expect(h.calls.map((call) => call.method)).toEqual(["preview.start"]);
  });

  it("edits to the same files open a second card before anything is touched", async () => {
    const h = harness({
      "landing.preflight": { unlandedCommits: 1, path: "C", overlappingPaths: ["src/app.ts"] },
      "landing.execute": { ok: true, newBranch: "ef/build" },
    });
    await h.emit(1, "build.completed", DONE);
    await h.answer(h.cards[0]!, "land_only");
    expect(h.cards[1]!.text).toContain("src/app.ts");
    expect(h.calls.map((call) => call.method)).toEqual(["landing.preflight"]);

    await h.answer(h.cards[1]!, "land_separate_branch");

    expect(h.calls.at(-1)).toEqual({ method: "landing.execute", params: { overlapChoice: "land_separate_branch" } });
    expect(h.said.at(-1)).toContain("ef/build");
  });

  it("/land says what happened, /land undo takes it back, /run reports a failed start", async () => {
    const h = harness({ "landing.undo": { ok: true, targetBranch: "main" }, "preview.start": { state: "failed", reason: "port taken" } });
    expect(await h.flow.landCommand("ses_1", "")).toContain("now in your folder, on main");
    expect(await h.flow.landCommand("ses_1", "undo")).toContain("Undone");
    h.flow.runCommand("ses_1");
    for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setImmediate(resolve));
    expect(h.said.join("\n")).toContain("Preview could not start. port taken");
  });

  it("the progress line says how the build ended", () => {
    const line = (payload: Record<string, unknown>) => milestoneFor({ seq: 7, type: "build.completed", payload })?.text;
    expect(line(DONE)).toBe("Build complete: 2 tasks accepted, 0 failed. Use the card below, or /land, to put it in your folder.");
    expect(line({ status: "failed", failedTaskIds: ["T-3", "T-4"] })).toBe("Build finished with 2 failed tasks.");
    expect(line({ status: "stopped" })).toBeUndefined();
  });
});
