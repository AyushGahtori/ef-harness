// E6: reading existing code is opt-in. When the owner's folder already has files, or the brief talks about existing code,
// discovery asks ONE question. The answer is stored as a normal decision. Only a "read" answer scans, once, with the
// chosen path. Opening a folder never scans it.

export const EXISTING_CODE_CRITERION = "project.existing_code";
export const EXISTING_CODE_DECISION_ID = "D-project-existing-code";
export const EXISTING_CODE_QUESTION =
  "This folder already has files. Should I read them so the plan builds on them, or start fresh in a new folder?";
export const EXISTING_CODE_QUESTION_NO_FILES =
  "You mentioned existing code. Should I read a folder so the plan builds on it, or start fresh in a new folder?";

export type ExistingCodeChoice =
  | { readonly kind: "start_fresh" }
  | { readonly kind: "read_existing"; readonly path: string }
  | { readonly kind: "read_folder"; readonly path: string };

/** What the discovery controller remembers for the project. `entries` is the top-level listing taken at open. */
export interface ExistingCodeState {
  readonly asked: boolean;
  readonly choice: ExistingCodeChoice | null;
  readonly entries: readonly string[] | null;
}

/**
 * What one folder read produced. `summary`: a short description to build on. `too_broad`: the folder (a drive root or the
 * home folder) is not read; the owner must name a project folder. `none`: read, but nothing to build on (text says why).
 */
export type ExistingCodeScan =
  | { readonly kind: "summary"; readonly text: string }
  | { readonly kind: "too_broad" }
  | { readonly kind: "none"; readonly text: string };

export interface ExistingCodePorts {
  /** Reads a folder (one call, no recursion). Undefined when the folder scan is not available in this build. */
  readonly scan?: ((path: string) => Promise<ExistingCodeScan>) | undefined;
  readonly recordChoice: (choice: ExistingCodeChoice) => void;
  readonly saveSummary: (summary: string) => void;
}

export const TOO_BROAD_LINE = "That folder is too broad to read; name a project folder.";

const EXISTING_CODE_BRIEF =
  /\b(?:my existing|existing (?:app|code|project|repo|repository|codebase|files)|this (?:repo|repository|codebase)|in folder\b|read the files|read my (?:code|files))/i;

/** True when the brief talks about code or files that already exist. */
export function briefMentionsExistingCode(text: string): boolean {
  return EXISTING_CODE_BRIEF.test(text);
}

/** A folder is crowded when it had any entry at open (the listing already excludes EF's own markers). */
export function isCrowdedFolder(entries: readonly string[]): boolean {
  return entries.length > 0;
}

/**
 * Reads the owner's answer. Returns null when the reply does not answer the question. The path after "read only this
 * folder:" is taken as typed; a bare "read only this folder" uses the folder already named in the question.
 */
export function parseExistingCodeAnswer(text: string, folder: string): ExistingCodeChoice | null {
  const trimmed = text.trim();
  const only = /read only(?: this folder)?\s*:?\s*(.*)$/i.exec(trimmed);
  if (only) {
    const path = (only[1] ?? "").trim().replace(/^["']|["']$/g, "");
    return { kind: "read_folder", path: path.length > 0 ? path : folder };
  }
  if (/\bstart fresh\b|\bfrom scratch\b|\bnew folder\b/i.test(trimmed)) return { kind: "start_fresh" };
  if (/\bread (?:my |the )?(?:existing )?(?:code|files|folder)\b|\bread them\b/i.test(trimmed)) {
    return { kind: "read_existing", path: folder };
  }
  return null;
}

/** Continue / Retry after planning stopped. These are not answers to the existing-code question. */
/** Whole-message resume phrases (after normalising): the message must be one of these, nothing more (B9.1). */
const RESUME_PHRASES: readonly string[] = [
  "continue",
  "retry",
  "resume",
  "go on",
  "keep going",
  "carry on",
  "pick up where you left off",
  "retry from where it stopped",
  "run planning again",
  "press retry",
];

/** One-word resume intents a typo may reach: the message must be one word within edit distance 2 of one of these. */
const RESUME_WORDS: readonly string[] = ["continue", "retry", "resume"];

/** Shortest one-word typo that counts: "try", "yes" or "ok" can never be a typo of a resume word (B9.1). */
const MIN_TYPO_LENGTH = 5;

/** A short message only: a real answer is never swallowed, however it reads (B9.1). */
const MAX_RESUME_CHARS = 60;

/** Lower case, punctuation and "pls" removed, spaces collapsed. "/retry!" reads as "retry"; "continue pls" as "continue". */
export function normalizeResumeText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, " ")
    .split(" ")
    .filter((word) => word.length > 0 && word !== "pls")
    .join(" ");
}

/** Levenshtein distance between two strings (a transposition counts as two edits). */
export function editDistance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      current.push(Math.min(current[j - 1]! + 1, previous[j]! + 1, previous[j - 1]! + cost));
    }
    previous = current;
  }
  return previous[b.length]!;
}

/**
 * True when the whole message is a request to resume the planning run that stopped: "continue", "retry", "resume",
 * "go on", "keep going", "carry on", "pick up where you left off", "/retry", with punctuation, case or "pls" around it,
 * or a one-word typo of continue, retry or resume ("contniue", "contineu", "retyr"). A longer message is an answer,
 * so "continue with stripe payments" is not a resume.
 */
export function isPlanningResumeText(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length === 0 || trimmed.length >= MAX_RESUME_CHARS) return false;
  const normalized = normalizeResumeText(trimmed);
  if (normalized.length === 0) return false;
  if (RESUME_PHRASES.includes(normalized)) return true;
  if (normalized.includes(" ")) return false;
  if (normalized.length < MIN_TYPO_LENGTH) return false;
  return RESUME_WORDS.some((word) => editDistance(normalized, word) <= 2);
}

/** The question line appended to a reply, or null when no question is due. Asked at most once per project. */
export function existingCodeQuestion(input: {
  readonly text: string;
  readonly folder: string;
  readonly state: ExistingCodeState;
}): string | null {
  if (input.state.asked || input.state.choice !== null) return null;
  const crowded = isCrowdedFolder(input.state.entries ?? []);
  const mentions = briefMentionsExistingCode(input.text);
  if (!crowded && !mentions) return null;
  // The brief clearly names existing files: the path is pre-filled with this folder, in the same question.
  const folderOption = `Read only this folder: ${mentions ? input.folder : "…"}`;
  const lead = crowded ? EXISTING_CODE_QUESTION : EXISTING_CODE_QUESTION_NO_FILES;
  return `${lead} Options: Start fresh (Recommended) / Read my existing code / ${folderOption}.`;
}

export interface ExistingCodeAnswerResult {
  /** The sentence to add to the reply, or null when there was no pending question. */
  readonly line: string | null;
  readonly choice: ExistingCodeChoice | null;
}

/**
 * Settles a pending question from the owner's next message. Only a "read" answer scans, exactly once, with the chosen
 * path. An unclear reply settles the question as "start fresh" (the safe default), so it is never asked again.
 */
export async function settleExistingCodeAnswer(
  input: { readonly text: string; readonly folder: string; readonly state: ExistingCodeState },
  ports: ExistingCodePorts,
): Promise<ExistingCodeAnswerResult> {
  if (!input.state.asked || input.state.choice !== null) return { line: null, choice: null };
  if (isPlanningResumeText(input.text)) return { line: null, choice: null };
  const parsed = parseExistingCodeAnswer(input.text, input.folder);
  const choice: ExistingCodeChoice = parsed ?? { kind: "start_fresh" };
  if (choice.kind === "start_fresh") {
    ports.recordChoice(choice);
    const note = parsed === null ? " I didn't catch a choice, so I'll start fresh." : "";
    return { line: `Starting fresh in a new folder; I won't read the existing files.${note}`, choice };
  }
  if (typeof ports.scan !== "function") {
    ports.recordChoice(choice);
    return {
      line: "Reading existing code is not available in this build yet, so I'll start fresh.",
      choice,
    };
  }
  let scanned: ExistingCodeScan;
  try {
    scanned = await ports.scan(choice.path);
  } catch (error) {
    ports.recordChoice(choice);
    const message = error instanceof Error ? error.message : String(error);
    return { line: `Reading ${choice.path} failed (${message}), so I'll continue without it.`, choice };
  }
  if (scanned.kind === "too_broad") {
    // Nothing is recorded: the question stays open, so the owner can answer with a project folder.
    return { line: TOO_BROAD_LINE, choice: null };
  }
  ports.recordChoice(choice);
  if (scanned.kind === "none") return { line: scanned.text, choice };
  ports.saveSummary(scanned.text);
  return { line: `I read ${choice.path}: ${scanned.text}`, choice };
}

/** Names that EF writes into a folder itself. They never count as the owner's files. */
export const EF_OWN_FOLDER_ENTRIES: ReadonlySet<string> = new Set([".ef-harness"]);
