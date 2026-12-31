/**
 * Plain words for what a worker is doing, used by the stage labels and the side panel. Ids never reach the screen: an
 * object or a title that is only an id is dropped, and a path is shown as its file name.
 */
import type { ActionVerb, WorkerRole } from "@ef-harness/shared-contracts/swarm-events.js";
import type { SwarmModel, WorkerRecord } from "./model.js";

/** Whether a string is an internal id rather than something a person wrote. */
export function looksLikeId(value: string): boolean {
  const text = value.trim();
  if (text.length === 0 || /\s/.test(text)) return false;
  if (/^[\w./-]+\.[a-z0-9]{1,5}$/i.test(text) || (text.includes("/") && !text.includes(":"))) return false;
  if (text.includes(":")) return true;
  if (/^(t|task|wi|call|req|dec|q|att|brief|stage|build|check|batch)[-_][\w-]*\d[\w-]*$/i.test(text)) return true;
  return /(^|[-_])[0-9a-f]{8,}($|[-_])/i.test(text) && /\d/.test(text);
}

/** `@name`, with any leading `@` the daemon already sent removed, so it is never doubled. */
export function atHandle(handle: string): string {
  return `@${handle.replace(/^@+/, "")}`;
}

function fileName(path: string): string {
  if (/\s/.test(path) || !path.includes("/")) return path;
  const parts = path.split("/").filter((part) => part.length > 0);
  return parts[parts.length - 1] ?? path;
}

/** The object of an action as a person would read it, or null when there is nothing readable in it. */
export function readableObject(object: string): string | null {
  const text = object.replace(/\s+/g, " ").trim();
  if (text.length === 0 || looksLikeId(text)) return null;
  return fileName(text);
}

/** One plain sentence for an action: "Writing gateway.ts", "Running tests", "Thinking". */
export function plainAction(verb: ActionVerb, object: string): string {
  const what = readableObject(object);
  switch (verb) {
    case "Read":
      return what === null ? "Reading" : `Reading ${what}`;
    case "Write":
      return what === null ? "Writing a file" : `Writing ${what}`;
    case "Edit":
      return what === null ? "Editing a file" : `Editing ${what}`;
    case "Run":
      if (what === "candidate") return "Submitting its work";
      return what === null ? "Running a command" : `Running ${what}`;
    case "Test":
      return what === null || what === "harness check" ? "Running tests" : `Testing ${what}`;
    case "Search":
      return what === null ? "Searching" : `Searching for ${what}`;
    case "Think":
      return what === null || what === "model call" ? "Thinking" : `Thinking: ${what}`;
    case "Ask":
      return what === null ? "Asking a question" : `Asking about ${what}`;
    case "Plan":
      return what === "working notes" ? "Updating its notes" : what === null ? "Planning" : `Planning ${what}`;
  }
}

export const ROLE_NAME: Readonly<Record<WorkerRole, string>> = {
  discovery: "Discovery",
  spec: "Spec writer",
  architect: "Architect",
  planner: "Planner",
  builder: "Builder",
  tester: "Tester",
};

const ROLE_WORK: Readonly<Record<WorkerRole, string>> = {
  discovery: "Collecting your requirements",
  spec: "Writing the spec",
  architect: "Designing the architecture",
  planner: "Planning the tasks",
  builder: "Building a task",
  tester: "Checking the build",
};

/** A short name: the role, numbered by spawn order among workers of the same role. */
export function workerShortName(model: SwarmModel, worker: WorkerRecord): string {
  let number = 0;
  for (const id of model.workerOrder) {
    const other = model.workers[id];
    if (other?.role !== worker.role) continue;
    number += 1;
    if (id === worker.id) break;
  }
  const name = ROLE_NAME[worker.role];
  return worker.role === "builder" || number > 1 ? `${name} ${String(number)}` : name;
}

/**
 * The handle a new worker is known by. The daemon sends `@name`, so the `@` is removed (the panel adds its own). A
 * builder's handle is its task id, which means nothing to a reader: such a handle becomes `builder-3` and the like, the
 * same number the stage shows.
 */
export function cleanHandle(model: SwarmModel, handle: string, role: WorkerRole): string {
  const bare = handle.replace(/^@+/, "");
  if (!looksLikeId(bare)) return bare;
  const number = model.workerOrder.filter((id) => model.workers[id]?.role === role).length + 1;
  return `${ROLE_NAME[role].toLowerCase().replace(/ /g, "-")}-${String(number)}`;
}

/** A board sender or recipient: `@handle` for a worker (the board names workers by id), else the name itself. */
export function partyLabel(model: SwarmModel, party: string): string {
  return atHandle(model.workers[party]?.handle ?? party);
}

/** The title of the task the coordinator briefed this worker with, or null when no readable one was sent. */
export function briefTitle(model: SwarmModel, workerId: string): string | null {
  for (let i = model.board.length - 1; i >= 0; i -= 1) {
    const post = model.board[i];
    if (post === undefined || post.kind !== "brief" || !post.to.includes(workerId)) continue;
    const match = /^Brief: (.+?)(?: \(attempt \d+\))?$/s.exec(post.body);
    const title = match?.[1]?.trim();
    if (title !== undefined && !looksLikeId(title)) return title;
  }
  for (let i = model.contextRequests.length - 1; i >= 0; i -= 1) {
    const request = model.contextRequests[i];
    if (request === undefined || request.requester !== workerId) continue;
    const title = /^Brief for (.+)$/s.exec(request.topic)?.[1]?.trim();
    if (title !== undefined && !looksLikeId(title)) return title;
  }
  return null;
}

/** What the worker's task is, in plain words. */
export function taskName(model: SwarmModel, worker: WorkerRecord): string {
  const brief = briefTitle(model, worker.id);
  if (brief !== null) return brief;
  const thread = worker.threadId === null ? undefined : model.threads[worker.threadId];
  // A phase thread's title ("Build", "Spec") says nothing about this worker's own work.
  if (thread !== undefined && !thread.id.startsWith("phase:")) return thread.title;
  return ROLE_WORK[worker.role];
}

/** A free-text message with no ids in it, or null when nothing readable is left. */
export function readableText(value: string): string | null {
  const text = value.replace(/_/g, " ").replace(/\s+/g, " ").trim();
  if (text.length === 0) return null;
  return text.split(" ").some((word) => looksLikeId(word.replace(/[.,;!?)]+$/, ""))) ? null : text;
}
