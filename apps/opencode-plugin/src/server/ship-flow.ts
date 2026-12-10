import type { ActionForms, FormReply } from "./action-forms.js";
import type { HarnessdClient } from "./harnessd/client.js";

/**
 * `/ship` (MUST 3). The daemon's ship RPCs approve each external effect with a hash of its exact payload. The window first asks
 * the daemon to plan each effect (`approval_required`, with the hash the approval needs), shows one card that lists what will
 * happen, and only on Approve sends each step with its hash, unchanged. Nothing external runs before that click. A branch with
 * no remote, or GitHub not signed in, gets the fix in words and no card. Rollback has its own card.
 */

export const APPROVE_SHIP = "Approve and ship";
export const NOT_NOW = "Not now";
export const APPROVE_ROLLBACK = "Approve rollback";
export const KEEP_DEPLOYMENT = "Keep the deployment";

export const SHIP_TARGETS = ["preview", "staging", "production"] as const;
export type ShipTarget = (typeof SHIP_TARGETS)[number];

export const SHIP_USAGE =
  "Say /ship to push this branch and open a pull request. Say /ship staging https://your-app.example.com to also deploy. " +
  "Roll back with /ship rollback staging https://your-app.example.com <previous commit>.";

const rec = (value: unknown): Record<string, unknown> => (value && typeof value === "object" ? (value as Record<string, unknown>) : {});

export interface ShipBlockerView {
  readonly code: string;
  readonly message: string;
  readonly fix: string;
}

export interface ShipReadinessView {
  readonly ready: boolean;
  readonly repoPath: string;
  readonly remote: { readonly name: string; readonly url: string | null };
  readonly branch: string | null;
  readonly headSha: string | null;
  readonly headSubject: string | null;
  readonly blockers: readonly ShipBlockerView[];
}

/** The daemon's readiness, read defensively: anything that is not a readiness answer reads as null. */
export function readShipReadiness(value: unknown): ShipReadinessView | null {
  const body = rec(value);
  if (typeof body.ready !== "boolean" || typeof body.repoPath !== "string") return null;
  const remote = rec(body.remote);
  const blockers = (Array.isArray(body.blockers) ? body.blockers : [])
    .map((blocker) => rec(blocker))
    .filter((blocker) => typeof blocker.code === "string" && typeof blocker.message === "string")
    .map((blocker) => ({
      code: String(blocker.code),
      message: String(blocker.message),
      fix: typeof blocker.fix === "string" ? blocker.fix : "",
    }));
  return {
    ready: body.ready,
    repoPath: body.repoPath,
    remote: {
      name: typeof remote.name === "string" ? remote.name : "origin",
      url: typeof remote.url === "string" ? remote.url : null,
    },
    branch: typeof body.branch === "string" ? body.branch : null,
    headSha: typeof body.headSha === "string" ? body.headSha : null,
    headSubject: typeof body.headSubject === "string" ? body.headSubject : null,
    blockers,
  };
}

/** The owner and repository of a GitHub remote (https, scp-style ssh, or ssh://); null for any other host. */
export function parseGitHubRemote(url: string | null): { readonly owner: string; readonly repo: string } | null {
  if (url === null) return null;
  const match = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(
    url.trim(),
  );
  return match ? { owner: match[1]!, repo: match[2]! } : null;
}

export type ShipArgs =
  | { readonly kind: "ship"; readonly target: ShipTarget | null; readonly liveUrl: string | null }
  | { readonly kind: "rollback"; readonly target: ShipTarget; readonly liveUrl: string; readonly previousSha: string }
  | { readonly kind: "error"; readonly message: string };

const isTarget = (value: string): value is ShipTarget => (SHIP_TARGETS as readonly string[]).includes(value);
const isHttpUrl = (value: string): boolean => /^https?:\/\/\S+$/.test(value);

/** Reads `/ship`'s argument: nothing (push and PR), a target and live URL (also deploy), or `rollback` with its three values. */
export function parseShipArgs(args: string): ShipArgs {
  const tokens = args.trim().split(/\s+/).filter((token) => token.length > 0);
  if (tokens.length === 0) return { kind: "ship", target: null, liveUrl: null };
  if (tokens[0] === "rollback") {
    const [, target, liveUrl, previousSha] = tokens;
    if (tokens.length !== 4 || !target || !isTarget(target) || !liveUrl || !isHttpUrl(liveUrl) || !previousSha || !/^[0-9a-f]{7,40}$/i.test(previousSha)) {
      return { kind: "error", message: `Rollback needs a target, the live URL, and the commit to roll back to. ${SHIP_USAGE}` };
    }
    return { kind: "rollback", target, liveUrl, previousSha };
  }
  const [target, liveUrl, ...extra] = tokens;
  if (extra.length > 0 || (target !== undefined && !isTarget(target))) {
    return { kind: "error", message: SHIP_USAGE };
  }
  if (target === undefined) {
    return liveUrl === undefined ? { kind: "ship", target: null, liveUrl: null } : { kind: "error", message: SHIP_USAGE };
  }
  if (liveUrl === undefined || !isHttpUrl(liveUrl)) {
    return { kind: "error", message: `A deploy needs the live URL: /ship ${target} https://your-app.example.com. ${SHIP_USAGE}` };
  }
  return { kind: "ship", target, liveUrl };
}

/** The words for a blocked ship: what is missing and the fix, with no card. */
export function blockersText(blockers: readonly ShipBlockerView[]): string {
  const lines = blockers.map((blocker) => (blocker.fix.length > 0 ? `${blocker.message}\nFix: ${blocker.fix}` : blocker.message));
  return `Nothing was pushed. /ship cannot run until this is fixed:\n${lines.join("\n\n")}`;
}

export interface PlannedEffect {
  readonly effectId: string;
  readonly requiredPayloadHash: string;
}

/** Reads a planned effect: only `approval_required` carries the hash that the approval must send back. */
export function readPlanned(value: unknown, method: string): PlannedEffect {
  const body = rec(value);
  if (body.code === "approval_required" && typeof body.requiredPayloadHash === "string" && typeof body.effectId === "string") {
    return { effectId: body.effectId, requiredPayloadHash: body.requiredPayloadHash };
  }
  const reason = typeof body.message === "string" ? body.message : "the daemon did not ask for approval";
  throw new Error(`${method} could not be planned: ${reason}`);
}

export interface ShipPlan {
  readonly repoPath: string;
  readonly remote: string;
  readonly branch: string;
  readonly headSha: string;
  readonly title: string;
  readonly base: string;
  readonly owner: string;
  readonly repo: string;
  readonly target: ShipTarget | null;
  readonly liveUrl: string | null;
  readonly push: PlannedEffect;
  readonly pr: PlannedEffect;
  readonly deploy: PlannedEffect | null;
}

const short = (sha: string): string => sha.slice(0, 8);

/** The card's words: every step that the Approve button runs, in order. Nothing else is done. */
export function describeShipPlan(plan: ShipPlan): string {
  const lines = [
    `Push branch ${plan.branch} to ${plan.remote} (commit ${short(plan.headSha)}).`,
    `Open a pull request "${plan.title}" into ${plan.base} on ${plan.owner}/${plan.repo}.`,
    plan.deploy && plan.target && plan.liveUrl
      ? `Deploy commit ${short(plan.headSha)} to ${plan.target} at ${plan.liveUrl}.`
      : "No deploy.",
    "Migrations: none recorded for this ship.",
    "Nothing runs until you choose Approve.",
  ];
  return lines.join("\n");
}

export interface ShipHost {
  readonly client: Pick<HarnessdClient, "call">;
  readonly forms: ActionForms;
  readonly say: (sessionID: string, text: string) => Promise<void>;
}

type StepOutcome = { readonly ok: true; readonly result: Record<string, unknown> } | { readonly ok: false; readonly code: string; readonly message: string };

function stepStopped(step: string, failure: { readonly code: string; readonly message: string }): string {
  if (failure.code === "approval_hash_mismatch") {
    return `The ${step} did not run: the branch changed after this card was made, so nothing after it ran. Run /ship again to see the new steps.`;
  }
  return `The ${step} did not go through: ${failure.message}. Nothing after it ran.`;
}

export class ShipFlow {
  constructor(private readonly host: ShipHost) {}

  /** The command: checks the branch and asks once. Returns the words the command posts now. */
  async start(sessionID: string, args: string): Promise<string> {
    const parsed = parseShipArgs(args);
    if (parsed.kind === "error") return parsed.message;
    if (parsed.kind === "rollback") return this.startRollback(sessionID, parsed);

    const readiness = readShipReadiness(await this.host.client.call("ship.readiness", {}, { timeoutMs: 30_000 }));
    if (!readiness) return "The ship check returned no readiness, so nothing was pushed.";
    if (!readiness.ready) return blockersText(readiness.blockers);
    const github = parseGitHubRemote(readiness.remote.url);
    if (!github) {
      return `Nothing was pushed. The remote ${readiness.remote.name} is not a GitHub repository, so /ship cannot open a pull request. Fix: git remote set-url ${readiness.remote.name} <your GitHub repository URL>, then run /ship again.`;
    }
    if (!readiness.branch || !readiness.headSha) {
      return "Nothing was pushed. This checkout is not on a branch with a commit. Check out your branch, commit your work, then run /ship again.";
    }

    const branch = readiness.branch;
    const headSha = readiness.headSha;
    const remote = readiness.remote.name;
    const base = "main";
    const title = readiness.headSubject ?? branch;
    const target = parsed.target;
    const liveUrl = parsed.liveUrl;
    // Each effect is planned, not run: the daemon records it and returns the hash that its approval must send back.
    const push = readPlanned(
      await this.host.client.call("ship.push", { repoPath: readiness.repoPath, remote, headRef: branch, baseRef: base, owner: github.owner, repo: github.repo }, { timeoutMs: 120_000 }),
      "ship.push",
    );
    const pr = readPlanned(
      await this.host.client.call("ship.openPr", { owner: github.owner, repo: github.repo, title, head: branch, base }, { timeoutMs: 120_000 }),
      "ship.openPr",
    );
    const deploy =
      target !== null && liveUrl !== null
        ? readPlanned(await this.host.client.call("ship.deploy", { targetEnv: target, commitSha: headSha, liveUrl }, { timeoutMs: 120_000 }), "ship.deploy")
        : null;
    const plan: ShipPlan = {
      repoPath: readiness.repoPath,
      remote,
      branch,
      headSha,
      title,
      base,
      owner: github.owner,
      repo: github.repo,
      target,
      liveUrl,
      push,
      pr,
      deploy,
    };
    await this.host.forms.open(
      {
        sessionID,
        title: "Ship this branch?",
        metadata: { kind: "ef.ship" },
        fields: [
          {
            key: "decision",
            type: "string",
            title: "Approve these steps?",
            description: describeShipPlan(plan),
            required: true,
            default: NOT_NOW,
            custom: false,
            options: [
              { value: APPROVE_SHIP, label: APPROVE_SHIP, description: "Run the steps listed, in order" },
              { value: NOT_NOW, label: NOT_NOW, description: "Nothing is pushed, opened, or deployed" },
            ],
          },
        ],
      },
      (reply: FormReply) => this.answerShip(sessionID, plan, reply),
    );
    return "Waiting for your approval on the ship card. Nothing has been pushed, opened, or deployed yet.";
  }

  /** Approve runs each planned step with its own hash, unchanged, and stops at the first one that does not go through. */
  async answerShip(sessionID: string, plan: ShipPlan, reply: FormReply): Promise<void> {
    if (reply.decision !== APPROVE_SHIP) {
      await this.host.say(sessionID, "Nothing was pushed, opened, or deployed.");
      return;
    }
    const done: string[] = [];
    const push = await this.execute("ship.push", {
      repoPath: plan.repoPath,
      remote: plan.remote,
      headRef: plan.branch,
      baseRef: plan.base,
      owner: plan.owner,
      repo: plan.repo,
      approvalHash: plan.push.requiredPayloadHash,
    });
    if (!push.ok) {
      await this.host.say(sessionID, stepStopped("push", push));
      return;
    }
    done.push(`Pushed ${plan.branch} to ${plan.remote}.`);

    const pr = await this.execute("ship.openPr", {
      owner: plan.owner,
      repo: plan.repo,
      title: plan.title,
      head: plan.branch,
      base: plan.base,
      approvalHash: plan.pr.requiredPayloadHash,
    });
    if (!pr.ok) {
      await this.host.say(sessionID, [...done, stepStopped("pull request", pr)].join("\n"));
      return;
    }
    done.push(typeof pr.result.url === "string" ? `Opened pull request ${pr.result.url}.` : "Opened the pull request.");

    if (plan.deploy && plan.target && plan.liveUrl) {
      const deployed = await this.execute("ship.deploy", {
        targetEnv: plan.target,
        commitSha: plan.headSha,
        liveUrl: plan.liveUrl,
        approvalHash: plan.deploy.requiredPayloadHash,
      });
      if (!deployed.ok) {
        await this.host.say(sessionID, [...done, stepStopped("deploy", deployed)].join("\n"));
        return;
      }
      done.push(`Deployed commit ${short(plan.headSha)} to ${plan.target}.`);
    }
    await this.host.say(sessionID, done.join("\n"));
  }

  private async startRollback(sessionID: string, args: { readonly target: ShipTarget; readonly liveUrl: string; readonly previousSha: string }): Promise<string> {
    const readiness = readShipReadiness(await this.host.client.call("ship.readiness", {}, { timeoutMs: 30_000 }));
    const headSha = readiness?.headSha ?? null;
    if (!headSha) return "Nothing was rolled back. This checkout has no commit to roll back from.";
    const planned = readPlanned(
      await this.host.client.call(
        "ship.rollback",
        { targetEnv: args.target, commitSha: headSha, liveUrl: args.liveUrl, previousSha: args.previousSha },
        { timeoutMs: 120_000 },
      ),
      "ship.rollback",
    );
    await this.host.forms.open(
      {
        sessionID,
        title: `Roll back ${args.target}?`,
        metadata: { kind: "ef.ship_rollback" },
        fields: [
          {
            key: "decision",
            type: "string",
            title: `Roll ${args.target} back?`,
            description: `Rolls ${args.target} back from commit ${short(headSha)} to ${short(args.previousSha)} at ${args.liveUrl}. Only this rollback runs; nothing is pushed.`,
            required: true,
            default: KEEP_DEPLOYMENT,
            custom: false,
            options: [
              { value: APPROVE_ROLLBACK, label: APPROVE_ROLLBACK, description: "Roll the deployment back now" },
              { value: KEEP_DEPLOYMENT, label: KEEP_DEPLOYMENT, description: "The deployment stays as it is" },
            ],
          },
        ],
      },
      (reply: FormReply) => this.answerRollback(sessionID, { ...args, commitSha: headSha, planned }, reply),
    );
    return `Waiting for your answer on the rollback card for ${args.target}. Nothing has been rolled back yet.`;
  }

  private async answerRollback(
    sessionID: string,
    input: { readonly target: ShipTarget; readonly liveUrl: string; readonly previousSha: string; readonly commitSha: string; readonly planned: PlannedEffect },
    reply: FormReply,
  ): Promise<void> {
    if (reply.decision !== APPROVE_ROLLBACK) {
      await this.host.say(sessionID, `Kept the deployment on ${input.target}. Nothing was rolled back.`);
      return;
    }
    const outcome = await this.execute("ship.rollback", {
      targetEnv: input.target,
      commitSha: input.commitSha,
      liveUrl: input.liveUrl,
      previousSha: input.previousSha,
      approvalHash: input.planned.requiredPayloadHash,
    });
    if (!outcome.ok) {
      await this.host.say(sessionID, stepStopped("rollback", outcome));
      return;
    }
    await this.host.say(sessionID, `Rolled ${input.target} back to commit ${short(input.previousSha)}.`);
  }

  private async execute(method: string, params: Record<string, unknown>): Promise<StepOutcome> {
    const raw = rec(await this.host.client.call(method, params, { timeoutMs: 300_000 }));
    if (raw.ok === true) return { ok: true, result: raw };
    return {
      ok: false,
      code: typeof raw.code === "string" ? raw.code : "failed",
      message: typeof raw.message === "string" ? raw.message : "no reason was given",
    };
  }
}
