import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { ActionForms, type FormApi } from "../src/server/action-forms.js";
import {
  STARTER_EMPTY_REPLY,
  STARTER_QUESTIONS,
  composeStory,
  folderState,
  offerStarter,
  shouldOfferStarter,
  starterFields,
} from "../src/server/starter.js";

/**
 * The five-question starter (MUST 5). A brand-new, empty, writable folder with no discovery yet gets one native form. Its
 * answers, or one long story in chat, both reach discovery as the person's next chat message. Real temporary folders are
 * used for the folder checks; the form and the submit are recorded by plain functions.
 */

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) fs.rmSync(root, { recursive: true, force: true });
});
function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `ef-starter-${prefix}-`));
  roots.push(dir);
  return dir;
}

describe("the five questions", () => {
  it("are exactly the five opening questions, in order", () => {
    expect(STARTER_QUESTIONS.map((question) => question.title)).toEqual([
      "What are you building?",
      "Who needs it and why?",
      "What happens in one successful use?",
      "What must the first demo prove?",
      "What is fixed, and what may we choose?",
    ]);
    const fields = starterFields();
    expect(fields.map((field) => field.key)).toEqual(["building", "who", "success", "firstDemo", "fixed"]);
    expect(fields.every((field) => field.required === false)).toBe(true);
  });
});

describe("when the starter is offered", () => {
  it("is offered only on an empty, writable folder with no discovery yet, and only once", () => {
    const empty = { empty: true, writable: true };
    expect(shouldOfferStarter({ folder: empty, discoveryTurns: 0, alreadyOffered: false })).toEqual({ offer: true });
    expect(shouldOfferStarter({ folder: empty, discoveryTurns: 0, alreadyOffered: true })).toEqual({ offer: false, reason: "already_offered" });
    expect(shouldOfferStarter({ folder: empty, discoveryTurns: 3, alreadyOffered: false })).toEqual({ offer: false, reason: "discovery_started" });
    expect(shouldOfferStarter({ folder: { empty: false, writable: true }, discoveryTurns: 0, alreadyOffered: false })).toEqual({
      offer: false,
      reason: "not_empty",
    });
    expect(shouldOfferStarter({ folder: { empty: true, writable: false }, discoveryTurns: 0, alreadyOffered: false })).toEqual({
      offer: false,
      reason: "read_only",
    });
  });

  it("treats a folder holding only dot-entries such as .git as empty, and a folder with a file as not empty", () => {
    const dir = tempDir("empty");
    fs.mkdirSync(path.join(dir, ".git"));
    expect(folderState(dir)).toEqual({ empty: true, writable: true });
    fs.writeFileSync(path.join(dir, "README.md"), "hi\n");
    expect(folderState(dir).empty).toBe(false);
  });

  it("reports a folder that does not exist as not empty and not writable, so no starter is offered", () => {
    expect(folderState(path.join(os.tmpdir(), "ef-starter-missing-does-not-exist"))).toEqual({ empty: false, writable: false });
  });
});

describe("the story discovery receives", () => {
  it("joins the non-blank answers in order, with their labels, and drops the blank ones", () => {
    const story = composeStory({ building: " a kitchen app ", who: "  ", success: "a cook adds a recipe", fixed: "" });
    expect(story).toBe("Building: a kitchen app\nOne successful use: a cook adds a recipe");
  });

  it("is empty when nothing was answered", () => {
    expect(composeStory({})).toBe("");
    expect(composeStory({ building: "   " })).toBe("");
  });
});

describe("offering the starter", () => {
  it("opens one form with the five questions, and submits the composed story as the next chat message", async () => {
    const created: Array<Record<string, unknown>> = [];
    const submitted: Array<{ sessionID: string; story: string }> = [];
    const says: string[] = [];
    const forms = new ActionForms(
      {
        create: async (input) => {
          created.push(input);
          return { id: "form-1" };
        },
      } satisfies FormApi,
      () => undefined,
      async () => undefined,
    );
    await offerStarter(
      forms,
      "s1",
      async (sessionID, story) => {
        submitted.push({ sessionID, story });
      },
      async (_sessionID, text) => {
        says.push(text);
      },
    );
    expect(created[0]?.metadata).toEqual({ kind: "ef.starter" });
    expect((created[0]?.fields as unknown[]).length).toBe(5);
    await forms.onOpenCodeEvent({ type: "form.replied", formID: "form-1", answer: { building: "a kitchen app", who: "cooks" } });
    expect(submitted).toEqual([{ sessionID: "s1", story: "Building: a kitchen app\nWho and why: cooks" }]);
    expect(says).toEqual([]);
  });

  it("an empty reply asks in chat for one or two sentences, and submits nothing", async () => {
    const forms = new ActionForms(
      { create: async () => ({ id: "form-1" }) } satisfies FormApi,
      () => undefined,
      async () => undefined,
    );
    const submitted: string[] = [];
    const says: string[] = [];
    await offerStarter(
      forms,
      "s1",
      async (_sessionID, story) => {
        submitted.push(story);
      },
      async (_sessionID, text) => {
        says.push(text);
      },
    );
    await forms.onOpenCodeEvent({ type: "form.replied", formID: "form-1", answer: {} });
    expect(submitted).toEqual([]);
    expect(says).toEqual([STARTER_EMPTY_REPLY]);
  });
});
