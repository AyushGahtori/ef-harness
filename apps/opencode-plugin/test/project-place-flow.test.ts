// covers: AREA-PLUGIN — "where should this project go?": when it is asked, how a typed answer is read, what each folder does
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { tempDir } from "@ef-harness/test-kit";
import type { ActionForms, FormReply } from "../src/server/action-forms.js";
import type { HarnessdClient } from "../src/server/harnessd/client.js";
import { CHOOSE_PLACE, CONTINUE_PROJECT, CREATE_FOLDER, CREATE_IT, ProjectPlaceFlow, readPlace, SET_UP_GIT, type ProjectPlaceHost } from "../src/server/project-place-flow.js";
import { EfTurns } from "../src/server/turn.js";

const IDEA = "Build a tiny notes tool in Node.js.\nTwo features only.";

interface Setup {
  readonly links?: readonly unknown[];
  /** This folder already is a project. */
  readonly project?: { readonly turns?: number; readonly phase?: string; readonly lost?: boolean };
  /** What the daemon says about a named folder. */
  readonly inspect?: Record<string, unknown>;
  /** How the daemon labels a message. By default the first is a request and later ones add to it. */
  readonly triage?: (text: string) => Record<string, unknown>;
  /** An empty folder instead of one with files. */
  readonly empty?: boolean;
  /** What `project.continue` returns when continuing an existing project. */
  readonly continueResult?: Record<string, unknown>;
}

function setup(options: Setup = {}) {
  const directory = tempDir("desk");
  if (!options.empty) {
    fs.mkdirSync(path.join(directory, "Shop-App"));
    fs.writeFileSync(path.join(directory, "todo.txt"), "x");
  }
  const steps: string[] = [];
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const stored = new Map<string, unknown>();
  const cards: Array<{ question: string; options: string[]; custom: boolean }> = [];
  const sent: string[] = [];
  const cancelled: string[] = [];
  let reply: ((value: FormReply) => Promise<void>) | undefined;

  const call = vi.fn(async (method: string, params: Record<string, unknown>) => {
    calls.push({ method, params });
    if (method === "links.get") return { links: options.links ?? [] };
    if (method === "snapshot.get") {
      if (options.project?.lost) throw new Error("Project proj-1 needs repair: its state database is missing.");
      return { sections: { discovery: { historySummary: { turnCount: options.project?.turns ?? 3 } } } };
    }
    if (method === "intake.triage") {
      const pending = params.pending as string[];
      return options.triage?.(String(params.text)) ?? { kind: pending.length > 0 ? "add" : "build" };
    }
    if (method === "workspace.inspect") return options.inspect ?? { kind: "empty" };
    if (method === "project.create") {
      steps.push("create");
      const workspaceDir = params.separate ? path.join(directory, "notes") : String(params.workspaceDir);
      return { project: { projectId: "proj-new", workspaceDir }, ...(params.inPlace && options.inspect ? { existingCode: "stack node; 4 files" } : {}) };
    }
    if (method === "project.continue") {
      return options.continueResult ?? {};
    }
    return {};
  });

  const project = options.project
    ? { projectId: "proj-1", workspaceDir: directory, title: "Swipe Shop", phase: options.project.phase ?? "discovering" }
    : null;
  const host: ProjectPlaceHost = {
    client: { call } as unknown as HarnessdClient,
    directory,
    forms: {
      open: async (input: { fields: Array<{ description: string; custom: boolean; options: Array<{ value: string }> }> }, handle: (value: FormReply) => Promise<void>) => {
        const field = input.fields[0] as (typeof input.fields)[number];
        cards.push({ question: field.description, options: (field.options ?? []).map((option) => option.value), custom: field.custom });
        reply = handle;
        return `form-${String(cards.length)}`;
      },
    } as unknown as ActionForms,
    storage: { get: async (key: string) => stored.get(key), set: async (key: string, value: unknown) => void stored.set(key, value) } as never,
    projects: { lookup: async () => undefined, project, removeSession: () => void steps.push("forget") },
    move: async (_sessionID, target) => void steps.push(`move:${path.relative(directory, target)}`),
    prompt: async () => void steps.push("prompt"),
    apply: async (_sessionID, text) => {
      sent.push(text);
      steps.push("apply");
      return { text: "ok" };
    },
    post: async (_sessionID, outcome) => void steps.push(`post:${outcome.text}`),
    cancel: async (_sessionID, formID) => void cancelled.push(formID),
    log: () => {},
  };

  const flow = new ProjectPlaceFlow(host);
  return {
    flow,
    directory,
    steps,
    calls,
    cards,
    sent,
    cancelled,
    paramsOf: (method: string) => calls.find((c) => c.method === method)?.params,
    answer: async (decision: string) => reply?.({ decision } as FormReply),
  };
}

describe("when it asks", () => {
  it("asks on a folder with files, with Continue, New Folder, and Choose choices plus a box to type in, and sends nothing", async () => {
    const t = setup();
    expect((await t.flow.gate("ses-1", IDEA))?.text).toContain("already has files");
    expect(t.cards).toHaveLength(1);
    expect(t.cards[0]).toMatchObject({ options: [CONTINUE_PROJECT, CREATE_FOLDER, CHOOSE_PLACE], custom: true });
    expect(t.steps).toEqual([]);
  });

  it("never asks on an empty folder for a build request", async () => {
    expect(await setup({ empty: true }).flow.gate("ses-1", IDEA)).toBeNull();
  });

  it("asks, in an empty folder, when a message could not be sorted, and builds when it is sent again", async () => {
    const t = setup({ empty: true, triage: () => ({ kind: "unknown", failed: true }) });
    expect((await t.flow.gate("ses-1", IDEA))?.text).toContain("Send the same message again");
    expect(t.steps).toEqual([]);
    expect(await t.flow.gate("ses-1", IDEA)).toBeNull();
  });

  it("answers a greeting in an empty folder without creating a project or starting discovery, then lets a build request through", async () => {
    const t = setup({
      empty: true,
      triage: (text) => (text === "hi" ? { kind: "talk", reply: "Hi! What would you like to build?" } : { kind: "build" }),
    });
    expect(await t.flow.gate("ses-1", "hi")).toEqual({ text: "Hi! What would you like to build?" });
    expect(t.cards).toEqual([]);
    expect(t.steps).toEqual([]);
    expect(await t.flow.gate("ses-1", IDEA)).toBeNull();
  });

  it("answers a greeting in an untouched 0-turn project without starting discovery", async () => {
    const t = setup({
      project: { turns: 0 },
      triage: (text) => (text === "hi" ? { kind: "talk", reply: "Hello!" } : { kind: "build" }),
    });
    expect(await t.flow.gate("ses-1", "hi")).toEqual({ text: "Hello!" });
    expect(t.cards).toEqual([]);
    expect(t.steps).toEqual([]);
    expect(await t.flow.gate("ses-1", IDEA)).toBeNull();
  });

  it("does not ask a chat that already belongs to a project", async () => {
    expect(await setup({ links: [{}] }).flow.gate("ses-1", IDEA)).toBeNull();
  });

  it("names the project the folder already has, but not while that project is still untouched or the folder has no files", async () => {
    expect((await setup({ project: {} }).flow.gate("ses-1", IDEA))?.text).toContain("Swipe Shop");
    expect(await setup({ project: { turns: 0 } }).flow.gate("ses-1", IDEA)).toBeNull();
    expect(await setup({ empty: true, project: { turns: 2, phase: "discovering" } }).flow.gate("ses-1", IDEA)).toBeNull();
    expect(await setup({ project: { turns: 0, phase: "stopped" } }).flow.gate("ses-1", IDEA)).not.toBeNull();
  });
});

describe("the answer", () => {
  it("new folder: its own project, the chat moves there, the message goes again, and no starter opens over it", async () => {
    const t = setup();
    await t.flow.gate("ses-1", IDEA);
    await t.answer(CREATE_FOLDER);
    expect(t.paramsOf("project.create")).toEqual({ workspaceDir: t.directory, title: "Build a tiny notes tool in Node.js", separate: true });
    expect(t.paramsOf("offer.claim")).toEqual({ kind: "starter", projectId: "proj-new" });
    expect(t.steps).toEqual(["create", "forget", "move:notes", "prompt"]);
  });

  it("choosing where it goes asks for the place in a box of its own, then uses it", async () => {
    const t = setup({ inspect: { kind: "git", uncommitted: 0 } });
    await t.flow.gate("ses-1", IDEA);
    await t.answer(CHOOSE_PLACE);
    expect(t.cards[1]).toMatchObject({ options: [], custom: true });
    expect(t.cards[1]?.question).toContain("Type a folder name");
    expect(t.steps).toEqual([]);
    await t.answer("shop-app");
    expect(t.steps).toContain("move:Shop-App");
  });

  it("never creates a folder from typed text alone: it asks first", async () => {
    for (const typed of ["hello there", "what is this", "my notes"]) {
      const t = setup();
      await t.flow.gate("ses-1", IDEA);
      await t.answer(typed);
      expect(t.cards[1]?.question).toContain(`There is no folder "${typed}"`);
      expect(fs.existsSync(path.join(t.directory, typed))).toBe(false);
      expect(t.steps).toEqual([]);
    }
  });

  it("a typed folder name that does not exist is created once confirmed, and the project goes in it", async () => {
    const t = setup();
    await t.flow.gate("ses-1", IDEA);
    await t.answer("my notes");
    await t.answer(CREATE_IT);
    expect(fs.statSync(path.join(t.directory, "my notes")).isDirectory()).toBe(true);
    expect(t.paramsOf("project.create")).toMatchObject({ workspaceDir: path.join(t.directory, "my notes"), inPlace: true });
    expect(t.steps).toContain("move:my notes");
  });

  it("a typed folder that has code: the project goes there and the chat is told what was read", async () => {
    const t = setup({ inspect: { kind: "git", uncommitted: 2 } });
    await t.flow.gate("ses-1", IDEA);
    await t.answer("in the shop-app folder");
    expect(t.steps).toContain("move:Shop-App");
    const note = await t.flow.takeNote("ses-1");
    expect(note).toContain("I read the code there: stack node; 4 files");
    expect(note).toContain("2 uncommitted");
    expect(await t.flow.takeNote("ses-1")).toBeUndefined();
  });

  it("files without Git: asks before writing anything, then sets Git up and continues", async () => {
    const t = setup({ inspect: { kind: "needs_git", leftOut: [".env", "node_modules/"] } });
    await t.flow.gate("ses-1", IDEA);
    await t.answer("shop-app");
    expect(t.cards[1]?.options).toContain(SET_UP_GIT);
    expect(t.cards[1]?.question).toContain(".env");
    expect(t.calls.some((c) => c.method === "workspace.setupGit" || c.method === "project.create")).toBe(false);
    await t.answer(SET_UP_GIT);
    expect(t.paramsOf("workspace.setupGit")).toEqual({ path: path.join(t.directory, "Shop-App") });
    expect(t.steps).toContain("move:Shop-App");
  });

  it("here: stays, puts the project in this folder and sends the message", async () => {
    const t = setup({ inspect: { kind: "git", uncommitted: 0 } });
    await t.flow.gate("ses-1", IDEA);
    await t.answer("here");
    expect(t.paramsOf("project.create")).toMatchObject({ workspaceDir: t.directory, inPlace: true });
    expect(t.steps).toEqual(["create", "apply", "post:ok"]);
    expect(await t.flow.gate("ses-1", "one more thing")).toBeNull();
  });

  it("here, with a project already: continues it and creates nothing", async () => {
    const t = setup({ project: {} });
    await t.flow.gate("ses-1", IDEA);
    await t.answer("here");
    expect(t.paramsOf("project.continue")).toEqual({ execute: true });
    expect(t.steps).toEqual(["apply", "post:ok"]);
  });

  it("Continue this project on an existing project with greeting posts the continuation audit report directly", async () => {
    const t = setup({
      project: { phase: "plan_preview" },
      continueResult: {
        started: false,
        message: "Loaded project context for todo2.\n\nArchitecture 100% · Plan 100% (31 tasks) · Code 0%.",
      },
    });
    await t.flow.gate("ses-1", "hi");
    expect(t.cards[0]?.options[0]).toBe(CONTINUE_PROJECT);
    await t.answer(CONTINUE_PROJECT);
    expect(t.paramsOf("project.continue")).toEqual({ execute: true });
    expect(t.sent).toEqual([]);
    expect(t.steps).toEqual(["post:Loaded project context for todo2.\n\nArchitecture 100% · Plan 100% (31 tasks) · Code 0%."]);
    // Subsequent chat messages go straight through without showing the card again.
    expect(await t.flow.gate("ses-1", "start building")).toBeNull();
  });

  it("Continue this project when a continuation loop starts posts the audit message without double-sending", async () => {
    const t = setup({
      project: { phase: "architecture" },
      continueResult: {
        started: true,
        message: "Continuing project from partial architecture (80% done — completing missing 20%).",
      },
    });
    await t.flow.gate("ses-1", IDEA);
    await t.answer(CONTINUE_PROJECT);
    expect(t.paramsOf("project.continue")).toEqual({ execute: true });
    expect(t.sent).toEqual([]);
    expect(t.steps).toHaveLength(1);
    expect(t.steps[0]).toContain("post:Continuing project from partial architecture (80% done — completing missing 20%).");
    expect(t.steps[0]).toContain("I have not acted on “Build a tiny notes tool");
  });

  it("Continue this project reports offline cloud error cleanly without marking the session as permanently placed", async () => {
    const t = setup({
      project: { phase: "architecture" },
      continueResult: {
        ok: false,
        started: false,
        offline: true,
        message: "Offline detected: your active cloud model (copilot) cannot be reached.",
      },
    });
    await t.flow.gate("ses-1", IDEA);
    await t.answer(CONTINUE_PROJECT);
    expect(t.sent).toEqual([]);
    expect(t.steps).toHaveLength(1);
    expect(t.steps[0]).toContain("post:Offline detected: your active cloud model (copilot) cannot be reached.");
    expect(t.steps[0]).toContain("I still have your request: “Build a tiny notes tool");
    // The request is still there: going ahead shows the card again.
    expect(await t.flow.gate("ses-1", "here")).not.toBeNull();
    expect(t.cards).toHaveLength(2);
  });

  it("a folder that cannot be used, or an answer it cannot read, asks again and says why", async () => {
    const t = setup({ inspect: { kind: "blocked", reason: "That folder holds other projects. Name the one you mean." } });
    await t.flow.gate("ses-1", IDEA);
    await t.answer("shop-app");
    expect(t.cards[1]?.question).toContain("holds other projects");
    await t.answer("well I was thinking it could maybe live somewhere nicer");
    expect(t.cards[2]?.question).toContain("does not name a folder");
    expect(t.steps).toEqual([]);
  });

  it("offers another folder instead of a dead end when this one's project lost its data", async () => {
    const t = setup({ project: { lost: true } });
    expect((await t.flow.gate("ses-1", IDEA))?.text).toContain("lost its data");
    await t.answer("here");
    expect(t.cards[1]?.question).toContain("lost its data");
  });
});

describe("a message sent while the question is still open", () => {
  it("is kept with the first one, sends nothing, and replaces the open card", async () => {
    const t = setup({ inspect: { kind: "git", uncommitted: 0 } });
    await t.flow.gate("ses-1", IDEA);
    const second = await t.flow.gate("ses-1", "also make it colourful");
    expect(second?.text).toContain("Nothing has been sent yet");
    expect(t.cancelled).toEqual(["form-1"]);
    expect(t.cards).toHaveLength(2);
    expect(t.steps).toEqual([]);
    await t.answer("here");
    expect(t.sent).toEqual([`${IDEA}\n\nalso make it colourful`]);
  });

  it("answers a question without a card, keeps the build request, and asks again when told to carry on", async () => {
    const t = setup({
      inspect: { kind: "git", uncommitted: 0 },
      triage: (text) => (text === "what is 2+2?" ? { kind: "talk", reply: "4" } : text === "ok do it" ? { kind: "go" } : { kind: "build" }),
    });
    await t.flow.gate("ses-1", IDEA);
    const talk = await t.flow.gate("ses-1", "what is 2+2?");
    expect(talk?.text).toContain("4");
    expect(talk?.text).toContain(`I still have your request: “${IDEA.slice(0, 20)}`);
    expect(t.cancelled).toEqual(["form-1"]);
    expect(t.cards).toHaveLength(1);
    expect((await t.flow.gate("ses-1", "ok do it"))?.text).toContain("card");
    expect(t.cards).toHaveLength(2);
    await t.answer("here");
    expect(t.sent).toEqual([IDEA]);
  });

  it("answers a question typed into the card's box instead of reading it as a folder name", async () => {
    const t = setup({
      inspect: { kind: "git", uncommitted: 0 },
      triage: (text) => (text === "tell me a joke" ? { kind: "talk", reply: "A joke." } : { kind: "build" }),
    });
    await t.flow.gate("ses-1", IDEA);
    await t.answer("tell me a joke");
    expect(t.steps.at(-1)).toContain("A joke.");
    expect(t.steps.at(-1)).toContain("I still have your request");
    expect(t.cards).toHaveLength(1);
    expect(fs.existsSync(path.join(t.directory, "tell me a joke"))).toBe(false);
  });

  it("shows no card at all for a question asked first", async () => {
    const t = setup({ triage: () => ({ kind: "talk", reply: "Paris." }) });
    expect(await t.flow.gate("ses-1", "what is the capital of France?")).toEqual({ text: "Paris." });
    expect(t.cards).toEqual([]);
    expect(t.steps).toEqual([]);
  });

  it("a new request replaces the waiting one, and one asked twice is sent once", async () => {
    const t = setup({ inspect: { kind: "git", uncommitted: 0 }, triage: () => ({ kind: "build" }) });
    await t.flow.gate("ses-1", IDEA);
    await t.flow.gate("ses-1", "build a calculator instead");
    await t.flow.gate("ses-1", "build a calculator instead");
    await t.answer("here");
    expect(t.sent).toEqual(["build a calculator instead"]);
  });

  it("is not added to the request when it only names the place", async () => {
    const t = setup({ inspect: { kind: "git", uncommitted: 0 } });
    await t.flow.gate("ses-1", IDEA);
    expect((await t.flow.gate("ses-1", "here"))?.text).toContain("card");
    await t.answer("here");
    expect(t.sent).toEqual([IDEA]);
  });
});

describe("reading what was typed", () => {
  it("knows here, new, a full path and a folder name, and does not guess at a sentence", () => {
    const base = tempDir("places");
    fs.mkdirSync(path.join(base, "Web"));
    for (const word of ["here", "Here.", "this folder", ".", "continue", CONTINUE_PROJECT, "continue this project"]) {
      expect(readPlace(word, base)).toEqual({ kind: "here" });
    }
    for (const word of ["new", "a new folder", CREATE_FOLDER]) expect(readPlace(word, base)).toEqual({ kind: "new" });
    expect(readPlace("web", base)).toEqual({ kind: "folder", directory: path.join(base, "Web") });
    expect(readPlace('"put it in the web folder"', base)).toEqual({ kind: "folder", directory: path.join(base, "Web") });
    expect(readPlace("my notes", base)).toEqual({ kind: "folder", directory: path.join(base, "my notes") });
    expect(readPlace("tools/cli", base)).toEqual({ kind: "folder", directory: path.join(base, "tools", "cli") });
    expect(readPlace(path.join(base, "elsewhere"), base)).toEqual({ kind: "folder", directory: path.join(base, "elsewhere") });
    for (const word of ["yes", "", "what?", "I want it somewhere my friends can see it"]) expect(readPlace(word, base)).toEqual({ kind: "unclear" });
  });
});

describe("the chat turn", () => {
  it("opens the next reply with where the project went", async () => {
    const turns = new EfTurns({ call: vi.fn() } as unknown as HarnessdClient, { workItemFor: () => undefined } as never, {} as never, () => {});
    turns.projectGate = async () => ({ text: "reply" });
    turns.takeArrivalNote = async () => "Working in the new folder.";
    expect((await turns.userText("ses-1", IDEA, "op-note")).text).toBe("Working in the new folder.\n\nreply");
  });

  it("asks before it ties the chat to a project, and sends nothing", async () => {
    const ensureOpen = vi.fn();
    const call = vi.fn();
    const turns = new EfTurns(
      { call } as unknown as HarnessdClient,
      { ensureOpen, workItemFor: () => undefined } as never,
      { get: async () => undefined, set: async () => {} } as never,
      () => {},
    );
    turns.projectGate = async () => ({ text: "Where?" });
    expect((await turns.userText("ses-1", IDEA, "op-1")).text).toBe("Where?");
    expect(ensureOpen).not.toHaveBeenCalled();
    expect(call).not.toHaveBeenCalled();
  });
});
