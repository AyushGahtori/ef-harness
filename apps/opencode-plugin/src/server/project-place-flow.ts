import fs from "node:fs";
import path from "node:path";
import type { ActionForms, FormReply } from "./action-forms.js";
import type { HarnessdClient } from "./harnessd/client.js";
import type { ProjectMap } from "./project-map.js";
import type { Storage, TurnOutcome } from "./turn.js";

/**
 * Where does this project go? Asked before a chat's first message when the folder is not empty: it has files, or it
 * already is a project with history. The answer is "a new folder here" or a place the person types. Which folders are
 * empty, hold code or need Git is decided by looking at the disk, never by a model. An empty folder is never asked about.
 */

export const CONTINUE_PROJECT = "Continue this project";
export const CREATE_FOLDER = "Create a new folder";
export const CHOOSE_PLACE = "Choose where it goes";
export const SET_UP_GIT = "Set up Git here";
export const CREATE_IT = "Yes, create it";

const LOST_DATA = /needs repair/i;
const MAX_TITLE_CHARS = 60;
const MAX_NAME_CHARS = 80;
const MAX_NAME_WORDS = 4;
const MAX_LISTED = 8;
/** Markers that are not the person's files (the daemon's `classifyWorkspace` ignores the same two). */
const NOT_FILES: ReadonlySet<string> = new Set([".git", ".ef-harness"]);

const rec = (value: unknown): Record<string, unknown> => (value && typeof value === "object" ? (value as Record<string, unknown>) : {});

export function hasOwnFiles(directory: string): boolean {
  try {
    return fs.readdirSync(directory).some((name) => !NOT_FILES.has(name));
  } catch {
    return false;
  }
}

export function samePath(left: string, right: string): boolean {
  const normalize = (value: string): string => {
    const resolved = path.resolve(value);
    return process.platform === "win32" ? resolved.toLowerCase() : resolved;
  };
  return normalize(left) === normalize(right);
}

/** The new project's name (and, slugged, its folder): the message's first line. */
export function projectTitle(text: string): string {
  const line = text.split("\n").map((part) => part.trim()).find((part) => part.length > 0) ?? "New project";
  return line.slice(0, MAX_TITLE_CHARS).replace(/[.\s]+$/u, "") || "New project";
}

export type Place =
  | { readonly kind: "new" }
  | { readonly kind: "here" }
  | { readonly kind: "folder"; readonly directory: string }
  | { readonly kind: "unclear" };

/**
 * Reads what the person typed: "here", a full path, or a folder name (inside `directory`), with a few filler words
 * around it. A longer sentence is not guessed at; the question is asked again.
 */
export function readPlace(answer: string, directory: string): Place {
  const text = answer.trim().replace(/^["'`]+|["'`]+$/g, "").trim();
  if (text === CREATE_FOLDER || /^(a )?new( folder| one)?[.!]?$/i.test(text)) return { kind: "new" };
  if (
    text === CONTINUE_PROJECT ||
    /^(\.[\\/]?|(right |in )?here|(in )?(this|the current|current) (folder|one|directory)|continue( this project| here)?|same (project|folder))[.!]?$/i.test(text)
  ) {
    return { kind: "here" };
  }
  if (path.isAbsolute(text)) return { kind: "folder", directory: path.resolve(text) };
  // A folder that is there under exactly these words wins; only then are words like "in the … folder" read as filler.
  const exact = existingChild(directory, text);
  if (exact !== undefined) return { kind: "folder", directory: path.resolve(directory, exact) };
  const name = text
    .replace(/^(please\s+)?((put|build|make) it\s+)?(use\s+)?((in|inside|into|at|under)\s+)?(the\s+)?((folder|directory)\s+((named|called)\s+)?)?/i, "")
    .replace(/(\s+(folder|directory|please))+$/i, "")
    .replace(/[.!\s]+$/u, "");
  const tooLong = name.length > MAX_NAME_CHARS || name.split(/\s+/).length > MAX_NAME_WORDS;
  if (name.length === 0 || tooLong || /[<>:"|?*]/.test(name) || /^(yes|no|ok|okay|sure)$/i.test(name)) return { kind: "unclear" };
  return { kind: "folder", directory: path.resolve(directory, existingChild(directory, name) ?? name) };
}

/** The folder's own spelling of `name`, when a child folder matches it without regard to case. */
function existingChild(directory: string, name: string): string | undefined {
  try {
    return fs.readdirSync(directory, { withFileTypes: true }).find((entry) => entry.isDirectory() && entry.name.toLowerCase() === name.toLowerCase())?.name;
  } catch {
    return undefined;
  }
}

export interface ProjectPlaceHost {
  readonly client: HarnessdClient;
  /** The folder of this plugin instance. */
  readonly directory: string;
  readonly forms: ActionForms;
  readonly storage: Storage;
  readonly projects: Pick<ProjectMap, "lookup" | "project" | "removeSession">;
  readonly move: (sessionID: string, directory: string) => Promise<void>;
  readonly prompt: (sessionID: string, text: string) => Promise<void>;
  /** Closes a card this flow opened, so a replacement is the one on screen. */
  readonly cancel: (sessionID: string, formID: string) => Promise<void>;
  /** Sends the message to this folder's project. Must not consult this gate again. */
  readonly apply: (sessionID: string, text: string) => Promise<TurnOutcome>;
  readonly post: (sessionID: string, outcome: TurnOutcome) => Promise<void>;
  /** Links this session to the existing project & attaches the live planning/architecture Updates stream. */
  readonly onContinueStarted?: (sessionID: string) => Promise<void> | void;
  readonly log: (event: string, fields: Record<string, unknown>) => void;
}

/** This folder's project, as the question names it: empty/untouched, non-empty with no project, one with history, or one whose saved data is gone. */
type Existing =
  | { readonly kind: "empty" }
  | { readonly kind: "none" }
  | { readonly kind: "history"; readonly title: string }
  | { readonly kind: "lost" };

type Sorted =
  | { readonly kind: "talk"; readonly reply: string }
  | { readonly kind: "build" | "add" | "go"; readonly unsure?: true };

const UNSURE_REPLY =
  "I couldn't tell whether that asks me to build something, so I haven't started anything. Send the same message again to build it, or ask your question another way.";

interface Talk {
  readonly role: "user" | "assistant";
  readonly text: string;
}

/**
 * A `\\\\server\\share` address. Windows cannot run npm or pnpm in one (their scripts start in the Windows folder
 * instead), so nothing could be built there. A mapped drive letter is not one.
 */
export function isNetworkAddress(directory: string): boolean {
  return /^\\\\(?![?.]\\)/.test(directory) || /^\/\/[^/]/.test(directory);
}

const NETWORK_REPLY =
  "EF cannot build in a network address (one that starts with \\\\). Copy the project into a folder on this PC, for example in Documents, or give the share a drive letter and open it from there.";

/** Messages of talk kept per chat, so a follow-up question has its context. */
const MAX_TALK = 8;

/** A chat with a build request waiting for a folder: the request so far, and the card on screen. */
interface Waiting {
  readonly texts: string[];
  readonly existing: Existing;
  formID?: string | undefined;
}

export class ProjectPlaceFlow {
  private readonly waiting = new Map<string, Waiting>();
  private readonly talked = new Map<string, Talk[]>();
  private readonly askedAbout = new Map<string, string>();

  constructor(private readonly host: ProjectPlaceHost) {}

  /**
   * Called before a chat message is tied to this folder's project. Returns the outcome to post instead of sending, or
   * null to send the message now. A question is answered and shows no card; only a request to build asks where it goes.
   */
  async gate(sessionID: string, text: string): Promise<TurnOutcome | null> {
    if (text.trim().length === 0 || (await this.host.storage.get(choiceKey(sessionID)))) return null;
    const open = this.waiting.get(sessionID);
    let existing = open?.existing ?? null;
    if (!existing) {
      try {
        existing = await this.needsAnswer(sessionID);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        // Any other failure is reported by the send itself, in its own words.
        if (!LOST_DATA.test(message)) {
          this.host.log("project.gate_failed", { sessionID, error: message });
          return null;
        }
        existing = { kind: "lost" };
      }
      if (existing === null) return null;
    }
    // Naming a place with a request waiting needs no model: the card is what takes it.
    const place = readPlace(text, this.host.directory);
    const namesPlace = place.kind === "here" || place.kind === "new" || (place.kind === "folder" && fs.existsSync(place.directory));
    if (open && namesPlace) return this.askAgain(sessionID, open);

    const sorted = await this.triage(sessionID, text, open?.texts ?? []);
    if (sorted.kind === "talk") return this.talk(sessionID, text, sorted.reply, open);
    if (existing.kind === "empty") {
      if (isNetworkAddress(this.host.directory)) return this.talk(sessionID, text, NETWORK_REPLY, open);
      // M1a: an empty folder has no card to ask with, so a message nobody could sort is asked about once.
      if (sorted.unsure && this.askedAbout.get(sessionID) !== text.trim()) {
        this.askedAbout.set(sessionID, text.trim());
        return this.talk(sessionID, text, UNSURE_REPLY, open);
      }
      this.askedAbout.delete(sessionID);
      this.host.log("project.gate", { sessionID, asked: false, reason: "empty_folder" });
      return null;
    }
    const waiting: Waiting = open ?? { texts: [], existing };
    this.waiting.set(sessionID, waiting);
    const said = text.trim().toLowerCase();
    if (sorted.kind === "build" || waiting.texts.length === 0) waiting.texts.splice(0, waiting.texts.length, text);
    else if (sorted.kind !== "go" && !waiting.texts.some((earlier) => earlier.trim().toLowerCase() === said)) waiting.texts.push(text);
    return this.askAgain(sessionID, waiting);
  }

  /** Shows the question (again), taking any card still open off the screen first. */
  private async askAgain(sessionID: string, open: Waiting): Promise<TurnOutcome> {
    await this.closeCard(sessionID, open);
    return held(await this.ask(sessionID));
  }

  /** An old card left open would be the one on screen. One already closed cannot be cancelled, which is fine. */
  private async closeCard(sessionID: string, open: Waiting): Promise<void> {
    if (open.formID) await this.host.cancel(sessionID, open.formID).catch(() => undefined);
    open.formID = undefined;
  }

  /** Answers without a card. A waiting request is kept, and the person is told so. */
  private async talk(sessionID: string, text: string, reply: string, open: Waiting | undefined): Promise<TurnOutcome> {
    const earlier = this.talked.get(sessionID) ?? [];
    this.talked.set(sessionID, [...earlier, { role: "user" as const, text }, { role: "assistant" as const, text: reply }].slice(-MAX_TALK));
    if (!open) return { text: reply };
    await this.closeCard(sessionID, open);
    return { text: `${reply}\n\nI still have your request: “${shortened(open.texts[0] ?? "")}”. Tell me to go ahead when you want it.` };
  }

  /** Request or talk. When nothing can say, the message counts as a request, so it is never silently dropped. */
  private async triage(sessionID: string, text: string, pending: readonly string[], atCard = false): Promise<Sorted> {
    try {
      const found = rec(
        await this.host.client.call(
          "intake.triage",
          { text, pending: [...pending], history: this.talked.get(sessionID) ?? [], ...(atCard ? { atCard: true } : {}) },
          { timeoutMs: 90_000 },
        ),
      );
      if (found.kind === "talk" && typeof found.reply === "string" && found.reply.length > 0) return { kind: "talk", reply: found.reply };
      if (found.kind === "build" || found.kind === "add" || found.kind === "go") return { kind: found.kind };
      const kind = pending.length > 0 ? "add" : "build";
      return found.failed === true ? { kind, unsure: true } : { kind };
    } catch (error) {
      this.host.log("project.triage_failed", { sessionID, error: String(error) });
      return { kind: pending.length > 0 ? "add" : "build", unsure: true };
    }
  }

  /** What to ask about, or null when the message can go straight to this folder. */
  private async needsAnswer(sessionID: string): Promise<Existing | null> {
    const skip = (reason: string): null => {
      this.host.log("project.gate", { sessionID, asked: false, reason });
      return null;
    };
    const links = rec(await this.host.client.call("links.get", { opencodeSessionId: sessionID })).links;
    if (Array.isArray(links) && links.length > 0) return skip("chat_already_in_project");
    // `lookup` creates nothing: no project may appear before the person has said where it goes.
    await this.host.projects.lookup();
    const project = this.host.projects.project;
    if (!project || !samePath(project.workspaceDir, this.host.directory)) {
      return hasOwnFiles(this.host.directory) ? { kind: "none" } : { kind: "empty" };
    }
    const snapshot = rec(await this.host.client.call("snapshot.get", {}, { timeoutMs: 30_000 }));
    const turns = Number(rec(rec(rec(snapshot.sections).discovery).historySummary).turnCount ?? 0);
    // Past discovery there is history even with no chat turn to count. While still discovering in an empty folder
    // (no files on disk yet), a new chat starts straight in this folder instead of asking where the project goes.
    if (project.phase === "discovering" && (turns === 0 || !hasOwnFiles(this.host.directory))) return { kind: "empty" };
    return { kind: "history", title: project.title };
  }

  /** Shows one card of this chat's question. */
  private async card(
    sessionID: string,
    kind: string,
    title: string,
    question: string,
    options: readonly Option[],
    handle: (decision: string) => Promise<void> = (decision) => this.answer(sessionID, decision),
  ): Promise<void> {
    const formID = await this.host.forms.open(
      {
        sessionID,
        title,
        metadata: { kind },
        fields: [
          {
            key: "decision",
            type: "string",
            title,
            description: question,
            required: true,
            custom: true,
            ...(options.length > 0 ? { options: [...options] } : {}),
          },
        ],
      },
      (reply: FormReply) => handle(reply.decision),
    );
    const open = this.waiting.get(sessionID);
    if (open) open.formID = formID;
  }

  private async ask(sessionID: string, problem?: string): Promise<string> {
    const existing = this.waiting.get(sessionID)?.existing ?? { kind: "none" as const };
    const base = path.basename(this.host.directory) || this.host.directory;
    const lead =
      existing.kind === "history"
        ? `"${base}" already has the project "${existing.title}".`
        : existing.kind === "lost"
          ? `The project saved for "${base}" has lost its data.`
          : `"${base}" already has files.`;
    const question = [problem, lead, "Where should this project go?"].filter(Boolean).join(" ");
    const options: Option[] = [];
    if (existing.kind === "history") {
      options.push({
        value: CONTINUE_PROJECT,
        label: CONTINUE_PROJECT,
        description: `Read "${existing.title}", audit architecture/plan/code gaps, and continue here`,
      });
    } else if (existing.kind === "none") {
      options.push({
        value: CONTINUE_PROJECT,
        label: CONTINUE_PROJECT,
        description: `Read existing files in "${base}", map architecture to code, and continue here`,
      });
    }
    options.push(
      { value: CREATE_FOLDER, label: CREATE_FOLDER, description: `A new folder inside "${base}"` },
      { value: CHOOSE_PLACE, label: CHOOSE_PLACE, description: placeHint(existing) },
    );
    await this.card(sessionID, "ef.project_place", "Where should this project go?", question, options);
    return question;
  }

  async answer(sessionID: string, decision: string): Promise<void> {
    const open = this.waiting.get(sessionID);
    if (!open) return;
    const { existing } = open;
    const again = async (problem: string): Promise<void> => {
      await this.ask(sessionID, problem);
    };
    // The second choice: one box to type the place into.
    if (decision === CHOOSE_PLACE) return this.card(sessionID, "ef.project_place", "Type where it should go", placeHint(existing), []);
    const place = readPlace(decision, this.host.directory);
    // The card's box is also where a question gets typed: words that are not a folder that is there may be talk.
    const worded = place.kind === "unclear" || (place.kind === "folder" && !fs.existsSync(place.directory) && /[\s?]/.test(decision.trim()));
    if (worded) {
      const sorted = await this.triage(sessionID, decision, open.texts, true);
      if (sorted.kind === "talk") {
        // The card that took these words is already off the screen.
        open.formID = undefined;
        await this.host.post(sessionID, await this.talk(sessionID, decision, sorted.reply, open));
        return;
      }
    }
    if (place.kind === "unclear") return again("That does not name a folder, so nothing was done.");
    const chosen = place.kind === "folder" ? place.directory : this.host.directory;
    if (isNetworkAddress(chosen)) return again(NETWORK_REPLY);
    if (place.kind === "new") {
      const created = await this.create({ workspaceDir: this.host.directory, title: this.title(sessionID), separate: true });
      return this.moveTo(sessionID, created, `Working in the new folder "${created.directory}".`);
    }
    const target = place.kind === "here" ? this.host.directory : place.directory;
    const stays = samePath(target, this.host.directory);
    if (stays && existing.kind === "history") return this.continueExistingHere(sessionID);
    if (stays && existing.kind === "lost") return again("That folder's project has lost its data.");
    if (!fs.existsSync(target)) return this.askCreate(sessionID, target);
    return this.use(sessionID, target, false);
  }

  /** A folder that is not there is made only on a click: typed words that were not meant as a name create nothing. */
  private async askCreate(sessionID: string, target: string): Promise<void> {
    const parent = path.dirname(target);
    if (!fs.existsSync(parent)) {
      await this.ask(sessionID, `There is no folder "${parent}".`);
      return;
    }
    const where = path.basename(parent) || parent;
    await this.host.forms.open(
      {
        sessionID,
        title: "Create this folder?",
        metadata: { kind: "ef.create_folder" },
        fields: [
          {
            key: "decision",
            type: "string",
            title: "Create this folder?",
            description: `There is no folder "${path.basename(target)}" in "${where}". Create it?`,
            required: true,
            custom: true,
            options: [
              { value: CREATE_IT, label: CREATE_IT, description: target },
              { value: CHOOSE_PLACE, label: CHOOSE_PLACE, description: "Type a different place" },
            ],
          },
        ],
      },
      async (reply: FormReply) => {
        if (reply.decision !== CREATE_IT) return this.answer(sessionID, reply.decision);
        fs.mkdirSync(target, { recursive: true });
        await this.use(sessionID, target, true);
      },
    ).then((formID) => {
      const open = this.waiting.get(sessionID);
      if (open) open.formID = formID;
    });
  }

  /** A folder that is there: refuse it, ask to set up Git in it, or put the project in it. */
  private async use(sessionID: string, target: string, made: boolean): Promise<void> {
    const found = rec(await this.host.client.call("workspace.inspect", { path: target }, { timeoutMs: 120_000 }));
    if (found.kind === "blocked") {
      await this.ask(sessionID, String(found.reason));
      return;
    }
    if (found.kind === "needs_git") return this.askGit(sessionID, target, Array.isArray(found.leftOut) ? found.leftOut.map(String) : []);
    return this.settle(sessionID, target, found, made);
  }

  /** The folder has files and no Git history. Nothing is written there until the person says so. */
  private async askGit(sessionID: string, target: string, leftOut: readonly string[]): Promise<void> {
    const listed = leftOut.slice(0, MAX_LISTED).join(", ");
    const more = leftOut.length > MAX_LISTED ? ` and ${String(leftOut.length - MAX_LISTED)} more` : "";
    const question =
      `"${target}" has files but no Git history. EF needs Git to work safely: it saves a first snapshot of your files.` +
      (leftOut.length > 0 ? ` Left out of it (secrets, large or generated files): ${listed}${more}.` : "") +
      ` Choose “${SET_UP_GIT}”, or type another place.`;
    const formID = await this.host.forms.open(
      {
        sessionID,
        title: "Set up Git there?",
        metadata: { kind: "ef.setup_git" },
        fields: [
          {
            key: "decision",
            type: "string",
            title: "Set up Git there?",
            description: question,
            required: true,
            custom: true,
            options: [
              { value: SET_UP_GIT, label: SET_UP_GIT, description: "Keeps your files as they are" },
              { value: CREATE_FOLDER, label: CREATE_FOLDER, description: "Leave that folder alone" },
            ],
          },
        ],
      },
      async (reply: FormReply) => {
        if (reply.decision !== SET_UP_GIT) return this.answer(sessionID, reply.decision);
        await this.host.client.call("workspace.setupGit", { path: target }, { timeoutMs: 120_000 });
        await this.settle(sessionID, target, { kind: "git", uncommitted: 0 }, false);
      },
    );
    const open = this.waiting.get(sessionID);
    if (open) open.formID = formID;
  }

  /** Puts the project in `target` (creating it unless that folder already is one) and sends the message there. */
  private async settle(sessionID: string, target: string, found: Record<string, unknown>, made: boolean): Promise<void> {
    const notes = [made ? `Created the folder "${target}" and working there.` : `Working in "${target}".`];
    let created: Created | undefined;
    if (found.kind !== "project") {
      created = await this.create({ workspaceDir: target, title: this.title(sessionID), inPlace: true });
      if (created.existingCode) notes.push(`I read the code there: ${created.existingCode}. EF is checking it for problems; /xray shows the report.`);
      // Pre-populate continuation context so ArchitectureStage receives existing code-to-architecture mapping.
      if (created.projectId) {
        await this.host.client
          .call("project.continue", { projectId: created.projectId, execute: false }, { timeoutMs: 20_000 })
          .catch(() => undefined);
      }
    }
    const uncommitted = Number(found.uncommitted ?? 0);
    if (uncommitted > 0) notes.push(`It has ${String(uncommitted)} uncommitted file(s); EF starts from your last commit.`);
    if (samePath(target, this.host.directory)) return this.sendHere(sessionID, notes.join(" "));
    await this.moveTo(sessionID, { directory: target, projectId: created?.projectId }, notes.join(" "));
  }

  private title(sessionID: string): string {
    return projectTitle(this.waiting.get(sessionID)?.texts[0] ?? "");
  }

  /** Everything the chat has asked for, and closes the question: the message is on its way. */
  private takeRequest(sessionID: string): string {
    const text = this.waiting.get(sessionID)?.texts.join("\n\n") ?? "";
    this.waiting.delete(sessionID);
    this.talked.delete(sessionID);
    return text;
  }

  private async create(params: Record<string, unknown>): Promise<Created> {
    const response = rec(await this.host.client.call("project.create", params, { timeoutMs: 120_000 }));
    const project = rec(response.project);
    if (typeof project.workspaceDir !== "string") throw new Error("The new project was created, but its folder was not returned.");
    return {
      directory: project.workspaceDir,
      projectId: typeof project.projectId === "string" ? project.projectId : undefined,
      existingCode: typeof response.existingCode === "string" ? response.existingCode : undefined,
    };
  }

  /** Where the project went, once, for the top of the reply to the person's message (in whichever folder it is sent). */
  async takeNote(sessionID: string): Promise<string | undefined> {
    const note = await this.host.storage.get(noteKey(sessionID));
    if (typeof note !== "string" || note.length === 0) return undefined;
    await this.host.storage.set(noteKey(sessionID), "" as never);
    return note;
  }

  private async continueExistingHere(sessionID: string): Promise<void> {
    // Register & attach this chat session BEFORE starting continuation so PlanningFollower streams live
    // mapping/architecture/planning Updates directly into this chat as soon as the daemon emits them.
    if (this.host.onContinueStarted) {
      await Promise.resolve(this.host.onContinueStarted(sessionID)).catch((error: unknown) => {
        this.host.log("project.continue_attach_failed", { sessionID, error: String(error) });
      });
    }

    let continueMsg = "";
    let startedLoop = false;
    let isOffline = false;
    try {
      const res = rec(await this.host.client.call("project.continue", { execute: true }, { timeoutMs: 30_000 }));
      if (typeof res.message === "string" && res.message.trim().length > 0) {
        continueMsg = res.message.trim();
      }
      startedLoop = res.started === true;
      isOffline = res.offline === true;
    } catch (error) {
      this.host.log("project.continue_failed", { sessionID, error: String(error) });
    }

    if (isOffline) {
      // Nothing ran, so the request is kept: the person's next go-ahead shows the card again.
      const open = this.waiting.get(sessionID);
      if (open) open.formID = undefined;
      const offline = continueMsg || "No internet connection detected for the active cloud model. Reconnect or switch to a local model under System, Connections.";
      await this.host.post(sessionID, { ...(await this.talk(sessionID, CONTINUE_PROJECT, offline, open)), transient: true });
      return;
    }

    const pendingText = this.waiting.get(sessionID)?.texts.join("\n\n").trim() ?? "";
    const isGreetingOnly = pendingText.length === 0 || /^(hi|hello|hey|yo|sup|continue|resume)[.!?]*$/i.test(pendingText);

    if (startedLoop || (continueMsg.length > 0 && isGreetingOnly)) {
      await this.host.storage.set(choiceKey(sessionID), "here" as never);
      this.takeRequest(sessionID);
      const said = continueMsg || "Loaded project context and continuing from where it left off.";
      // The run that just started does not read these words, so say so instead of dropping them.
      const unsent = isGreetingOnly ? "" : `\n\nI have not acted on “${shortened(pendingText)}” yet. Send it again when this run has finished.`;
      await this.host.post(sessionID, { text: `${said}${unsent}` });
      // Ensure live Updates stream attaches even if the first pipeline.stage event fired slightly after project.continue returned.
      if (startedLoop && this.host.onContinueStarted) {
        await Promise.resolve(this.host.onContinueStarted(sessionID)).catch(() => undefined);
      }
      return;
    }

    return this.sendHere(sessionID, continueMsg);
  }

  private async sendHere(sessionID: string, note: string): Promise<void> {
    await this.host.storage.set(choiceKey(sessionID), "here" as never);
    await this.host.storage.set(noteKey(sessionID), note as never);
    const outcome = await this.host.apply(sessionID, this.takeRequest(sessionID));
    if (outcome.text.length > 0 || outcome.question) await this.host.post(sessionID, outcome);
  }

  private async moveTo(sessionID: string, to: { readonly directory: string; readonly projectId?: string | undefined }, note: string): Promise<void> {
    // The folder the chat lands in must not ask again, even when it has a project with history.
    await this.host.storage.set(choiceKey(sessionID), "moved" as never);
    // The person has just said what to build: the five-question starter must not open over it in the new folder.
    if (to.projectId) {
      await this.host.client.call("offer.claim", { kind: "starter", projectId: to.projectId }).catch((error: unknown) => {
        this.host.log("project.starter_claim_failed", { error: String(error) });
      });
    }
    await this.host.storage.set(noteKey(sessionID), note as never);
    const text = this.takeRequest(sessionID);
    // The chat is leaving this folder: its move is ours, not one to warn about.
    this.host.projects.removeSession(sessionID);
    await this.host.move(sessionID, to.directory);
    await this.host.prompt(sessionID, text);
    this.host.log("project.placed", { sessionID, directory: to.directory });
  }
}

interface Option {
  readonly value: string;
  readonly label: string;
  readonly description: string;
}

/** A request on one line, short enough to quote back. */
function shortened(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > 80 ? `${line.slice(0, 79)}…` : line;
}

const held = (question: string): TurnOutcome => ({ text: `${question} Answer the card below. Nothing has been sent yet.` });

interface Created {
  readonly directory: string;
  readonly projectId: string | undefined;
  readonly existingCode?: string | undefined;
}

/** What can be typed as a place, for the folder the person is in. */
function placeHint(existing: Existing): string {
  if (existing.kind === "history") return `Type a folder name, a full path, or “here” to continue "${existing.title}"`;
  return existing.kind === "lost" ? "Type another folder name or a full path" : "Type a folder name, a full path, or “here”";
}

const choiceKey = (sessionID: string): string => `project-choice:${sessionID}`;
const noteKey = (sessionID: string): string => `project-note:${sessionID}`;
