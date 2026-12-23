// E6: the daemon side of the "read existing code?" question. The top-level listing of the owner's folder is taken once,
// the first time discovery runs for the project (no recursion). The answer is stored as a normal decision. A scan
// happens only for a "read" answer, through the injected scan port.
import { readdirSync } from "node:fs";
import path from "node:path";
import {
  EF_OWN_FOLDER_ENTRIES,
  EXISTING_CODE_CRITERION,
  EXISTING_CODE_DECISION_ID,
  type ExistingCodeChoice,
  type ExistingCodeScan,
  type ExistingCodeState,
} from "@ef-harness/discovery";
import type { WorkspaceScanResult } from "../bootstrap/workspace-scan.js";
import type { ActiveProjectRuntime } from "../project/project-runtime.js";

export const META_EXISTING_CODE = "discovery_existing_code";
export const META_EXISTING_CODE_SUMMARY = "discovery_existing_code_summary";
/** The research fact the architecture stage gets for the existing code. Its id is fixed so a re-run replaces it. */
export const EXISTING_CODE_FACT_ID = "existing-code";
export const META_USER_DOCUMENTS = "discovery_user_documents";
/** The same documents whole, as JSON of {file, text}. */
export const META_USER_DOCUMENTS_FULL = `${META_USER_DOCUMENTS}_full`;
const SUMMARY_MAX_CHARS = 300;
/** Written by the project record when the owner's chosen parent differs from the project folder. Optional. */
export const META_CHOSEN_FOLDER = "discovery_chosen_folder";

const EMPTY_STATE: ExistingCodeState = { asked: false, choice: null, entries: null };

export interface ExistingCodeSnapshot {
  /** The folder the owner chose (the parent), or the project folder when no parent was recorded. */
  readonly folder: string;
  readonly state: ExistingCodeState;
}

/** The top-level entries of `folder`, minus EF's own markers and the project subfolder EF created. No recursion. */
export function readTopLevelEntries(folder: string, projectFolder: string): string[] {
  let names: string[];
  try {
    names = readdirSync(folder, { withFileTypes: true }).map((entry) => entry.name);
  } catch {
    return [];
  }
  const ownSubfolder = path.resolve(path.dirname(projectFolder)) === path.resolve(folder)
    ? path.basename(projectFolder)
    : null;
  return names
    // Git history alone is not files of the owner's: a folder EF has just created holds only that.
    .filter((name) => name !== ".git" && !EF_OWN_FOLDER_ENTRIES.has(name) && name !== ownSubfolder)
    .sort((a, b) => a.localeCompare(b));
}

function parseState(raw: string | null): ExistingCodeState {
  if (!raw) return EMPTY_STATE;
  try {
    const parsed = JSON.parse(raw) as Partial<ExistingCodeState>;
    return {
      asked: parsed.asked === true,
      choice: parsed.choice ?? null,
      entries: Array.isArray(parsed.entries) ? parsed.entries.filter((e): e is string => typeof e === "string") : null,
    };
  } catch {
    return EMPTY_STATE;
  }
}

function writeState(runtime: ActiveProjectRuntime, state: ExistingCodeState): void {
  runtime.stateDb.setMeta(META_EXISTING_CODE, JSON.stringify(state));
}

/** Reads the question state. The first read takes the folder listing and keeps it, so EF's own later files do not count. */
export function readExistingCodeSnapshot(runtime: ActiveProjectRuntime): ExistingCodeSnapshot {
  const chosen = runtime.stateDb.getMeta(META_CHOSEN_FOLDER);
  const folder = chosen && chosen.trim().length > 0 ? chosen.trim() : runtime.workspaceDir;
  const stored = parseState(runtime.stateDb.getMeta(META_EXISTING_CODE));
  if (stored.entries !== null) return { folder, state: stored };
  const state: ExistingCodeState = {
    ...stored,
    entries: readTopLevelEntries(folder, runtime.workspaceDir),
  };
  writeState(runtime, state);
  return { folder, state };
}

/** Marks the question as asked, so it is never asked twice. */
export function markExistingCodeAsked(runtime: ActiveProjectRuntime): void {
  const current = parseState(runtime.stateDb.getMeta(META_EXISTING_CODE));
  writeState(runtime, { ...current, asked: true });
}

/** Stores the owner's choice, and writes it as a normal decision once. */
export function recordExistingCodeChoice(runtime: ActiveProjectRuntime, choice: ExistingCodeChoice): void {
  const current = parseState(runtime.stateDb.getMeta(META_EXISTING_CODE));
  writeState(runtime, { ...current, asked: true, choice });
  const repo = runtime.discovery.repo;
  if (repo.findDecisionByCriterion(runtime.workItemId, EXISTING_CODE_CRITERION) !== null) return;
  const value = choice.kind === "start_fresh" ? "start_fresh" : `${choice.kind}:${choice.path}`;
  repo.transaction(() => {
    const change = repo.allocateChangeSet({
      origin: "chat",
      author: "developer",
      summary: `Existing code: ${choice.kind}`,
    });
    repo.insertDecision({
      id: EXISTING_CODE_DECISION_ID,
      title: EXISTING_CODE_CRITERION,
      text: value,
      fields: {
        criterion: EXISTING_CODE_CRITERION,
        criterionId: EXISTING_CODE_CRITERION,
        status: "settled",
        basis: "explicit",
        value,
        selectedOptionId: choice.kind,
        work_item: runtime.workItemId,
      },
      changeSetId: change.id,
      rev: change.rev,
    });
  });
}

/**
 * Turns the owner's folder read (workspace.scan) into the short text discovery shows and stores. Top folders are not
 * part of the scan result yet, so the summary names the stack, the file count, and whether the listing was cut short.
 */
export function summarizeWorkspaceScan(result: WorkspaceScanResult): ExistingCodeScan {
  if (result.reason === "too_broad") return { kind: "too_broad" };
  if (!result.scanned) {
    return {
      kind: "none",
      text:
        result.reason === "already_initialized_or_not_a_repo"
          ? "That folder is already an EF project or is not a repository, so there is nothing new to read."
          : "Nothing was read there.",
    };
  }
  const frameworks = result.frameworks ?? [];
  const parts = [
    frameworks.length > 0 ? `stack ${frameworks.join(", ")}` : "stack not detected",
    `${String(result.fileCount ?? 0)} files`,
    result.truncated === true ? "the listing stopped early, so this is partial" : null,
    result.recorded === true ? "recorded in this project" : "summary only, nothing recorded",
  ].filter((part): part is string => part !== null);
  return { kind: "summary", text: parts.join("; ").slice(0, SUMMARY_MAX_CHARS) };
}

/** The research fact for the architecture input, or none when no summary is stored. */
export function existingCodeResearchFacts(
  summary: string | null | undefined,
  documents?: string | null,
  longMessages?: string | null,
  attachedFiles?: string | null,
): readonly { readonly id: string; readonly title: string; readonly text: string }[] {
  const text = (summary ?? "").trim();
  const facts = text.length === 0 ? [] : [{ id: EXISTING_CODE_FACT_ID, title: "Existing code", text }];
  if (documents) facts.push({ id: "owner-documents", title: "Your documents", text: documents });
  if (longMessages) facts.push({ id: "owner-long-message", title: "Your full message", text: longMessages });
  if (attachedFiles) facts.push({ id: "owner-attached-files", title: "Files you attached", text: attachedFiles });
  return facts;
}

/**
 * The scan port the discovery controller calls for "read my existing code": one bounded read of the chosen folder, then
 * its summary. `run` is the daemon's runWorkspaceScan with the project bound; a test passes a fake.
 */
export async function scanExistingCodeFolder(input: {
  readonly scanPath: string;
  readonly run: (scanPath: string) => Promise<WorkspaceScanResult>;
}): Promise<ExistingCodeScan> {
  return summarizeWorkspaceScan(await input.run(input.scanPath));
}
