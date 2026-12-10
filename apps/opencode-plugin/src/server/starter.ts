import fs from "node:fs";
import type { ActionForms, FormFieldSpec } from "./action-forms.js";

/**
 * The five-question starter (Vision section 4, MUST item 5). On a brand-new, empty, writable folder with no discovery yet,
 * one native form asks the five opening questions. Answers can be typed here or as one long story in chat; both reach
 * discovery through the same chat turn. It is never offered again once discovery has started.
 */

export const STARTER_QUESTIONS = [
  { key: "building", title: "What are you building?", label: "Building" },
  { key: "who", title: "Who needs it and why?", label: "Who and why" },
  { key: "success", title: "What happens in one successful use?", label: "One successful use" },
  { key: "firstDemo", title: "What must the first demo prove?", label: "First demo must prove" },
  { key: "fixed", title: "What is fixed, and what may we choose?", label: "Fixed, and what we may choose" },
] as const;

export interface FolderState {
  readonly empty: boolean;
  readonly writable: boolean;
}

/** Empty means nothing in the folder but dot-entries such as `.git`. Writable is checked with the process's own rights. */
export function folderState(dir: string): FolderState {
  let empty = false;
  try {
    empty = fs.readdirSync(dir).filter((name) => !name.startsWith(".")).length === 0;
  } catch {
    empty = false;
  }
  let writable = false;
  try {
    fs.accessSync(dir, fs.constants.W_OK);
    writable = true;
  } catch {
    writable = false;
  }
  return { empty, writable };
}

export type StarterDecision =
  | { readonly offer: true }
  | { readonly offer: false; readonly reason: "not_empty" | "read_only" | "discovery_started" | "already_offered" };

/** The starter is offered only on an empty, writable folder with no discovery turns yet, and once per plugin instance. */
export function shouldOfferStarter(input: {
  readonly folder: FolderState;
  readonly discoveryTurns: number;
  readonly alreadyOffered: boolean;
}): StarterDecision {
  if (input.alreadyOffered) return { offer: false, reason: "already_offered" };
  if (input.discoveryTurns > 0) return { offer: false, reason: "discovery_started" };
  if (!input.folder.empty) return { offer: false, reason: "not_empty" };
  if (!input.folder.writable) return { offer: false, reason: "read_only" };
  return { offer: true };
}

/** The five answers as one story for discovery. Blank answers are left out. Empty when nothing was answered. */
export function composeStory(answers: Readonly<Record<string, unknown>>): string {
  const lines: string[] = [];
  for (const question of STARTER_QUESTIONS) {
    const value = answers[question.key];
    if (typeof value !== "string") continue;
    const text = value.trim();
    if (text.length > 0) lines.push(`${question.label}: ${text}`);
  }
  return lines.join("\n");
}

export function starterFields(): FormFieldSpec[] {
  return STARTER_QUESTIONS.map((question) => ({
    key: question.key,
    type: "string",
    title: question.title,
    description: "Optional. Answer briefly; you can refine it in chat later.",
    required: false,
  }));
}

export const STARTER_EMPTY_REPLY =
  "Tell me what you're building in a sentence or two, and who it is for. I'll take it from there.";

/**
 * Opens the starter in `sessionID`. `submit` receives the composed story and sends it as the person's first chat message.
 * Returns the form id, or undefined when the form was not created.
 */
export async function offerStarter(
  forms: ActionForms,
  sessionID: string,
  submit: (sessionID: string, story: string) => Promise<void>,
  say: (sessionID: string, text: string) => Promise<void>,
): Promise<string | undefined> {
  return forms.open(
    {
      sessionID,
      title: "Start here",
      metadata: { kind: "ef.starter" },
      fields: starterFields(),
    },
    async ({ answer }) => {
      const story = composeStory(answer);
      if (story.length === 0) {
        await say(sessionID, STARTER_EMPTY_REPLY);
        return;
      }
      await submit(sessionID, story);
    },
  );
}
