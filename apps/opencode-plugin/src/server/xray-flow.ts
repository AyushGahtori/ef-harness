import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { ActionForms, FormReply } from "./action-forms.js";
import type { HarnessdClient, HarnessdEvent } from "./harnessd/client.js";
import type { PluginLog } from "./log.js";

/**
 * Brownfield X-Ray for an existing repo (MUST 6). Opening a folder that already holds code runs harnessd's brownfield
 * pass: the L1 index, the test-health baseline, the X-Ray areas. This module reports that pass in the session and opens
 * the X-Ray panel. It never writes into the user's checkout: the plugin only reads git state here, and the daemon's
 * snapshot path is read-only (the daemon-owned gap for test health is in the F12/report list).
 */

export const XRAY_OPENING_LEAD = "Here's what your repo does today";
export const XRAY_QUESTION = "What do you want to change?";
export const RETRY_XRAY = "Retry X-Ray";
export const SKIP_XRAY = "Not now";
export const CANCEL_XRAY = "Cancel X-Ray";
export const KEEP_RUNNING_XRAY = "Keep running";

const CODE_EXTENSIONS = new Set([
  ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".py", ".go", ".rs", ".java", ".kt", ".swift", ".rb", ".php", ".cs",
  ".c", ".cc", ".cpp", ".h", ".hpp", ".vue", ".svelte", ".dart",
]);
const SKIP_DIRS = new Set([".git", "node_modules", "dist", "build", "out", "target", "vendor", ".next", "coverage", "__pycache__", ".venv", "venv"]);

export type RepoKind = "not_repo" | "no_code" | "no_commits" | "git_unavailable" | "repo";
export interface RepoCheck {
  readonly kind: RepoKind;
  /** True when HEAD names no branch. X-Ray still runs on the current commit. */
  readonly detached: boolean;
}

const rec = (value: unknown): Record<string, unknown> => (value && typeof value === "object" ? (value as Record<string, unknown>) : {});

/** True when a code file exists within a bounded walk. Stops at the first hit; never reads file contents. */
export function hasCodeFiles(dir: string, maxDepth = 4, maxEntries = 5_000): boolean {
  const queue: Array<{ dir: string; depth: number }> = [{ dir, depth: 0 }];
  let seen = 0;
  while (queue.length > 0) {
    const current = queue.shift();
    if (!current) break;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      seen += 1;
      if (seen > maxEntries) return false;
      if (entry.isFile() && CODE_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) return true;
      if (entry.isDirectory() && !SKIP_DIRS.has(entry.name) && current.depth < maxDepth) {
        queue.push({ dir: path.join(current.dir, entry.name), depth: current.depth + 1 });
      }
    }
  }
  return false;
}

/** Runs a read-only git command in `dir`. `ran` is false when git itself could not start. */
function gitQuery(dir: string, args: readonly string[]): Promise<{ readonly ran: boolean; readonly ok: boolean }> {
  return new Promise((resolve) => {
    execFile("git", ["-C", dir, ...args], { windowsHide: true, timeout: 15_000 }, (error) => {
      if (error && (error as NodeJS.ErrnoException).code === "ENOENT") resolve({ ran: false, ok: false });
      else resolve({ ran: true, ok: error === null });
    });
  });
}

/** What kind of folder this is. Only "repo" gets an X-Ray; the others get a plain message or nothing. */
export async function classifyRepo(dir: string): Promise<RepoCheck> {
  if (!fs.existsSync(path.join(dir, ".git"))) return { kind: "not_repo", detached: false };
  if (!hasCodeFiles(dir)) return { kind: "no_code", detached: false };
  const head = await gitQuery(dir, ["rev-parse", "--verify", "-q", "HEAD"]);
  if (!head.ran) return { kind: "git_unavailable", detached: false };
  if (!head.ok) return { kind: "no_commits", detached: false };
  const symbolic = await gitQuery(dir, ["symbolic-ref", "-q", "HEAD"]);
  return { kind: "repo", detached: !symbolic.ok };
}

/** True for an existing git repo with code and at least one commit: the folders X-Ray runs on. */
export async function hasCodeRepo(dir: string): Promise<boolean> {
  return (await classifyRepo(dir)).kind === "repo";
}

interface XrayCounts {
  readonly totalAreas: number;
  readonly healthy: number;
  readonly degraded: number;
  readonly broken: number;
  readonly unknown: number;
  readonly totalAnomalies: number;
}

/** The X-Ray section from `snapshot.get`, or null while the pass has not produced one. */
export function readXraySection(snapshot: unknown): { readonly areas: readonly { readonly name: string; readonly fileCount: number }[]; readonly summary: XrayCounts; readonly generatedAtMs: number } | null {
  const xray = rec(rec(rec(snapshot).sections).xray);
  if (xray.schema !== "brownfield-xray@1" || !Array.isArray(xray.areas)) return null;
  const summary = rec(xray.summary);
  const count = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) ? value : 0);
  const areas = xray.areas.map((area) => {
    const record = rec(area);
    return { name: typeof record.name === "string" ? record.name : "unnamed area", fileCount: count(record.fileCount) };
  });
  return {
    areas,
    summary: {
      totalAreas: count(summary.totalAreas),
      healthy: count(summary.healthy),
      degraded: count(summary.degraded),
      broken: count(summary.broken),
      unknown: count(summary.unknown),
      totalAnomalies: count(summary.totalAnomalies),
    },
    generatedAtMs: count(xray.generatedAtMs),
  };
}

/** "Here's what your repo does today: ..." in plain words: the area counts, anomalies and the largest areas. */
export function xrayOpeningText(section: NonNullable<ReturnType<typeof readXraySection>>): string {
  const s = section.summary;
  const largest = [...section.areas].sort((a, b) => b.fileCount - a.fileCount).slice(0, 3).map((area) => area.name);
  const areas = s.totalAreas === 1 ? "1 app area" : `${s.totalAreas} app areas`;
  const health = `${s.healthy} healthy, ${s.degraded} degraded, ${s.broken} broken${s.unknown > 0 ? `, ${s.unknown} unknown` : ""}`;
  const anomalies = s.totalAnomalies === 1 ? "1 open anomaly" : `${s.totalAnomalies} open anomalies`;
  const top = largest.length > 0 ? ` Largest: ${largest.join(", ")}.` : "";
  return `${XRAY_OPENING_LEAD}: ${areas} (${health}), ${anomalies}.${top}`;
}

export interface XrayHost {
  /** True when this chat already said what to do with the code, so the report does not ask. */
  readonly alreadyAsked?: (sessionID: string) => Promise<boolean>;
  readonly client: HarnessdClient;
  readonly forms: ActionForms;
  readonly log: PluginLog;
  say(sessionID: string, text: string): Promise<void>;
  openPanel?(panel: "xray"): Promise<void>;
}

/**
 * The X-Ray conversation for this folder. `begin` runs on opening an existing repo, `show` backs `/xray`, `onEvent`
 * reports the brownfield pass as it runs. A pass that fails gets a message and a Retry form; Retry is `brownfield.rescan`.
 */
export class XrayFlow {
  /** X-Ray results already posted, by their generation time, so a reopen does not repeat them. */
  private readonly posted = new Set<number>();
  /** A progress card is open for the running pass (one per pass, opened only when real work starts). */
  private progressOpen = false;
  /** The cancel was already reported (by the form answer), so the daemon's cancelled event posts nothing again. */
  private cancelReported = false;

  constructor(private readonly host: XrayHost) {}

  /** Opening an existing repo: open the X-Ray panel and report where the pass stands. */
  async begin(sessionID: string, directory: string): Promise<"opened" | "skipped"> {
    const check = await classifyRepo(directory);
    if (check.kind === "not_repo" || check.kind === "no_code") return "skipped";
    // No commits: nothing to read yet. Silent on open (owner decision: no "reopen to see X-Ray" message).
    if (check.kind === "no_commits") return "skipped";
    if (check.kind === "git_unavailable") {
      await this.host.say(sessionID, "X-Ray needs git to read this repo, and git could not be started. Install git, then reopen the project.");
      return "skipped";
    }
    await this.host.openPanel?.("xray");
    const existing = readXraySection(await this.host.client.call("snapshot.get", {}, { timeoutMs: 30_000 }).catch(() => null));
    if (existing) {
      await this.announce(sessionID, existing);
      return "opened";
    }
    const note = check.detached ? " HEAD is detached, so X-Ray reads the current commit." : "";
    await this.host.say(sessionID, `Reading your repo now. Nothing in your checkout changes.${note}`);
    return "opened";
  }

  /** `/xray`: open the panel and post the current X-Ray, or say it is still being read. */
  async show(sessionID: string, directory: string): Promise<string> {
    const check = await classifyRepo(directory);
    if (check.kind !== "repo") {
      await this.begin(sessionID, directory);
      return "X-Ray runs on an existing git repo with code and at least one commit.";
    }
    await this.host.openPanel?.("xray");
    const section = readXraySection(await this.host.client.call("snapshot.get", {}, { timeoutMs: 30_000 }).catch(() => null));
    if (!section) return "X-Ray is still reading your repo. It will post here when it is ready.";
    await this.announce(sessionID, section, true);
    return "Opened X-Ray in the side panel.";
  }

  /** Brownfield events for this folder's project. Progress is posted at the start of each long step, the result once. */
  async onEvent(event: HarnessdEvent, sessionID: string): Promise<void> {
    switch (event.type) {
      case "brownfield.service.started":
        this.cancelReported = false;
        return;
      case "brownfield.index.started":
        await this.offerProgress(sessionID);
        await this.host.say(sessionID, "Indexing the code (read-only)…");
        return;
      case "brownfield.test_health.started":
        await this.offerProgress(sessionID);
        await this.host.say(sessionID, "Measuring test health in an isolated copy, so your checkout is not touched…");
        return;
      case "brownfield.service.cancelled":
        this.progressOpen = false;
        if (!this.cancelReported) {
          this.cancelReported = true;
          await this.host.say(sessionID, "X-Ray cancelled. Nothing in your checkout changed.");
        }
        return;
      case "brownfield.service.completed": {
        this.progressOpen = false;
        const section = readXraySection(await this.host.client.call("snapshot.get", {}, { timeoutMs: 30_000 }).catch(() => null));
        if (section) {
          await this.announce(sessionID, section);
          return;
        }
        await this.offerRetry(sessionID, "X-Ray finished without an area map.");
        return;
      }
      case "brownfield.service.failed":
        this.progressOpen = false;
        await this.offerRetry(sessionID, typeof event.payload.message === "string" ? event.payload.message : "The repo read did not finish.");
        return;
      default:
        return;
    }
  }

  /** Posts the opening lead and the question, once per X-Ray generation unless `force` (the `/xray` command). */
  private async announce(sessionID: string, section: NonNullable<ReturnType<typeof readXraySection>>, force = false): Promise<void> {
    if (!force && this.posted.has(section.generatedAtMs)) return;
    this.posted.add(section.generatedAtMs);
    await this.host.say(sessionID, xrayOpeningText(section));
    if (!(await this.host.alreadyAsked?.(sessionID))) await this.host.say(sessionID, XRAY_QUESTION);
  }

  private async offerRetry(sessionID: string, message: string): Promise<void> {
    this.host.log("xray.failed", { message });
    await this.host.say(sessionID, `X-Ray did not finish: ${message} Nothing in your checkout changed.`);
    await this.host.forms.open(
      {
        sessionID,
        title: "X-Ray did not finish",
        metadata: { kind: "ef.xray_retry" },
        fields: [
          {
            key: "decision",
            type: "string",
            title: "Try reading the repo again?",
            description: "The read only reads your checkout. Retrying starts the same read-only pass again.",
            required: true,
            default: RETRY_XRAY,
            custom: false,
            options: [
              { value: RETRY_XRAY, label: RETRY_XRAY, description: "Run the read again" },
              { value: SKIP_XRAY, label: SKIP_XRAY, description: "Leave X-Ray for later" },
            ],
          },
        ],
      },
      (reply: FormReply) => this.answerRetry(sessionID, reply),
    );
  }

  /** Retry is `brownfield.rescan`: the daemon reuses or restarts the pass for this folder's project. */
  async answerRetry(sessionID: string, reply: FormReply): Promise<void> {
    if (reply.decision !== RETRY_XRAY) {
      await this.host.say(sessionID, "X-Ray stays off for now. Say /xray when you want it.");
      return;
    }
    await this.host.client.call("brownfield.rescan", {}, { timeoutMs: 30_000 });
    await this.host.say(sessionID, "Reading your repo again.");
  }

  /** Opens one progress card per running pass, with Cancel. Opened only when real work starts, never for an unchanged repo. */
  private async offerProgress(sessionID: string): Promise<void> {
    if (this.progressOpen) return;
    this.progressOpen = true;
    try {
      await this.host.forms.open(
        {
          sessionID,
          title: "X-Ray is reading your repo",
          metadata: { kind: "ef.xray_progress" },
          fields: [
            {
              key: "decision",
              type: "string",
              title: "X-Ray scan in progress",
              description: "The read only reads your checkout. Cancel stops it and discards partial results.",
              required: true,
              default: KEEP_RUNNING_XRAY,
              custom: false,
              options: [
                { value: KEEP_RUNNING_XRAY, label: KEEP_RUNNING_XRAY, description: "Let the X-Ray read finish" },
                { value: CANCEL_XRAY, label: CANCEL_XRAY, description: "Stop the read and discard partial results" },
              ],
            },
          ],
        },
        (reply: FormReply) => this.answerProgress(sessionID, reply),
      );
    } catch (error) {
      this.progressOpen = false;
      throw error;
    }
  }

  /** Cancel calls `brownfield.cancel` and posts one line; Keep running leaves the scan alone. */
  async answerProgress(sessionID: string, reply: FormReply): Promise<void> {
    this.progressOpen = false;
    if (reply.decision !== CANCEL_XRAY) return;
    // Set before the call: the daemon's cancelled event can arrive before the call returns, and must not post a second line.
    this.cancelReported = true;
    const res = rec(await this.host.client.call("brownfield.cancel", {}, { timeoutMs: 30_000 }));
    await this.host.say(
      sessionID,
      res.cancelled === true ? "X-Ray cancelled. Partial results were discarded." : "No X-Ray scan is currently running.",
    );
  }
}
