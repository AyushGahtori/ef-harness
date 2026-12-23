import type { ActionForms, FormReply } from "./action-forms.js";
import type { HarnessdClient } from "./harnessd/client.js";

/**
 * `/fix-myself <task>` (MUST 2): a person fixed a task by hand and asks EF Harness to verify it clean. The window checks the
 * task's human-fix state, asks once with a native form (nothing is committed before the answer), and then runs
 * `humanFix.start`. The result card says pass or fail and lists what was checked. Nothing is pushed or merged here.
 */

export const VERIFY_FIX = "Verify and commit my fix";
export const NOT_YET = "Not yet";

export interface FixCheck {
  readonly id: string;
  readonly label: string;
  readonly ok: boolean;
  readonly detail: string | null;
}

export interface FixResult {
  readonly status: "pass" | "fail";
  readonly taskId: string;
  readonly commitSha: string;
  readonly checked: readonly FixCheck[];
  readonly failedCheckIds: readonly string[];
  readonly reason: string;
}

export interface FixStatus {
  readonly found: boolean;
  readonly taskId: string;
  readonly state: string | null;
  readonly verificationStatus: string | null;
}

const rec = (value: unknown): Record<string, unknown> => (value && typeof value === "object" ? (value as Record<string, unknown>) : {});
const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);

/** The task id from the command's argument: one token of letters, digits, dots, dashes or underscores; null for anything else. */
export function parseTaskArg(args: string): string | null {
  const token = args.trim();
  return /^[A-Za-z0-9._-]+$/.test(token) ? token : null;
}

/** Reads the daemon's result; anything that is not a well-formed result reads as null. */
export function readFixResult(value: unknown): FixResult | null {
  const body = rec(value);
  if ((body.status !== "pass" && body.status !== "fail") || typeof body.taskId !== "string" || typeof body.commitSha !== "string") {
    return null;
  }
  const checked = (Array.isArray(body.checked) ? body.checked : [])
    .map((stage) => rec(stage))
    .filter((stage) => typeof stage.id === "string" && typeof stage.label === "string")
    .map((stage) => ({
      id: String(stage.id),
      label: String(stage.label),
      ok: stage.ok === true,
      detail: typeof stage.detail === "string" ? stage.detail : null,
    }));
  return {
    status: body.status,
    taskId: body.taskId,
    commitSha: body.commitSha,
    checked,
    failedCheckIds: strings(body.failedCheckIds),
    reason: typeof body.reason === "string" ? body.reason : "",
  };
}

export function readFixStatus(value: unknown): FixStatus {
  const body = rec(value);
  return {
    found: body.found === true,
    taskId: typeof body.taskId === "string" ? body.taskId : "",
    state: typeof body.state === "string" ? body.state : null,
    verificationStatus: typeof body.verificationStatus === "string" ? body.verificationStatus : null,
  };
}

/** The result card's words: the verdict, the commit it is about, and each check with what it found. */
export function describeFixResult(result: FixResult): string {
  const short = result.commitSha.slice(0, 8);
  const verdict =
    result.status === "pass"
      ? `${result.taskId} passed every clean check. Commit ${short} holds your edits and is verified.`
      : `${result.taskId} did not pass clean verification: ${result.failedCheckIds.join(", ") || "a check failed"}. Commit ${short} holds your edits, but it is not verified yet.`;
  const checks = result.checked.map((check) => {
    const outcome = check.ok ? "ok" : "FAILED";
    const detail = check.detail && check.detail.length > 0 ? ` (${check.detail})` : "";
    return `- ${check.label}: ${outcome}${detail}`;
  });
  return [verdict, ...(checks.length > 0 ? ["Checked:", ...checks] : ["Checked: nothing ran."])].join("\n");
}

export interface FixMyselfHost {
  readonly client: Pick<HarnessdClient, "call">;
  readonly forms: ActionForms;
  readonly say: (sessionID: string, text: string) => Promise<void>;
}

export class FixMyselfFlow {
  constructor(private readonly host: FixMyselfHost) {}

  /** The command: checks the task, then asks once. Returns the words the command posts now; nothing is committed here. */
  async start(sessionID: string, args: string): Promise<string> {
    const taskId = parseTaskArg(args);
    if (taskId === null) return "Say /fix-myself with the task id, for example /fix-myself T-4.";
    const reply = await this.host.client.call("humanFix.status", { taskId }, { timeoutMs: 30_000 });
    const notReady = (reply as { notReady?: unknown } | null)?.notReady;
    if (typeof notReady === "string") return notReady;
    const status = readFixStatus(reply);
    if (!status.found) return `No task ${taskId} is waiting for a human fix.`;
    await this.host.forms.open(
      {
        sessionID,
        title: `Verify your fix to ${taskId}`,
        metadata: { kind: "ef.fix_myself" },
        fields: [
          {
            key: "decision",
            type: "string",
            title: `Verify your fix to ${taskId}?`,
            description:
              "Commits the edits you made to this task with your git name as author, then runs the clean checks. Nothing is pushed or merged.",
            required: true,
            default: NOT_YET,
            custom: false,
            options: [
              { value: VERIFY_FIX, label: VERIFY_FIX, description: "Commit the edits and run the clean checks now" },
              { value: NOT_YET, label: NOT_YET, description: "Nothing is committed. Your edits stay as they are." },
            ],
          },
        ],
      },
      (reply: FormReply) => this.answer(sessionID, taskId, reply),
    );
    return `Waiting for your answer on the verify card for ${taskId}. Nothing has been committed yet.`;
  }

  /** Verify runs the check once; anything else commits nothing. A failed call reaches the session through the form handler. */
  async answer(sessionID: string, taskId: string, reply: FormReply): Promise<void> {
    if (reply.decision !== VERIFY_FIX) {
      await this.host.say(sessionID, `Nothing was committed for ${taskId}. Your edits are still as you left them.`);
      return;
    }
    const result = readFixResult(await this.host.client.call("humanFix.start", { taskId, entry: "chat" }, { timeoutMs: 300_000 }));
    if (!result) {
      await this.host.say(sessionID, `The check for ${taskId} returned no result, so nothing is marked verified.`);
      return;
    }
    await this.host.say(sessionID, describeFixResult(result));
  }
}
