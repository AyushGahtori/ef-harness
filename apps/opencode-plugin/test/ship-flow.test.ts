import { describe, expect, it } from "vitest";
import { ActionForms, type FormApi } from "../src/server/action-forms.js";
import type { HarnessdClient } from "../src/server/harnessd/client.js";
import { registerCommands, type CommandHost, type CommandInvocation } from "../src/server/commands.js";
import {
  APPROVE_ROLLBACK,
  APPROVE_SHIP,
  KEEP_DEPLOYMENT,
  NOT_NOW,
  ShipFlow,
  describeShipPlan,
  parseGitHubRemote,
  parseShipArgs,
  readShipReadiness,
} from "../src/server/ship-flow.js";

/**
 * `/ship` (MUST 3). `GitHubShipDouble` is a named double for the daemon's ship RPCs and GitHub. It follows the daemon's
 * approval protocol: a step without a hash is only planned (`approval_required`, with the hash its approval must send back);
 * a step with the matching hash runs; a stale hash is refused with `approval_hash_mismatch`. It records every call, so each
 * test can show that nothing external ran before the approval. The daemon side is covered by
 * apps/daemon/tests/rpc/ship-readiness.test.ts and apps/daemon/tests/ship/ship-rpc.test.ts.
 */

interface Call {
  readonly method: string;
  readonly params: Record<string, unknown>;
}

const READY = {
  ready: true,
  repoPath: "C:/work/app",
  remote: { name: "origin", url: "https://github.com/acme/app.git" },
  branch: "feature/checkout",
  headSha: "9f1c2aa0e4b7d3c1a2b3c4d5e6f7a8b9c0d1e2f3",
  headSubject: "Add checkout totals",
  githubSignedIn: true,
  blockers: [],
};

const HASHES: Record<string, string> = {
  "ship.push": "push-hash-1",
  "ship.openPr": "pr-hash-1",
  "ship.deploy": "deploy-hash-1",
  "ship.rollback": "rollback-hash-1",
};

function GitHubShipDouble(options: { readonly readiness?: unknown; readonly mismatchOn?: string } = {}) {
  const calls: Call[] = [];
  const client = {
    call: async (method: string, params: Record<string, unknown> = {}) => {
      calls.push({ method, params });
      if (method === "ship.readiness") return options.readiness ?? READY;
      const expected = HASHES[method];
      if (!expected) return {};
      const effectId = `eff-${method}`;
      if (typeof params.approvalHash !== "string") {
        return { ok: false, rejected: true, code: "approval_required", effectId, requiredPayloadHash: expected };
      }
      if (params.approvalHash !== expected || options.mismatchOn === method) {
        return { ok: false, rejected: true, code: "approval_hash_mismatch", message: "Approval hash does not match canonical effect payload", effectId, requiredPayloadHash: expected };
      }
      if (method === "ship.openPr") return { ok: true, number: 12, url: "https://github.com/acme/app/pull/12" };
      return { ok: true, pushed: true };
    },
  };
  return { client: client as unknown as HarnessdClient, calls };
}

function setup(options: { readonly readiness?: unknown; readonly mismatchOn?: string } = {}) {
  const double = GitHubShipDouble(options);
  const created: Array<Record<string, unknown>> = [];
  const forms = new ActionForms(
    {
      create: async (input) => {
        created.push(input);
        return { id: `form-${String(created.length)}` };
      },
    } satisfies FormApi,
    () => undefined,
    async () => undefined,
  );
  const said: string[] = [];
  const flow = new ShipFlow({
    client: double.client,
    forms,
    say: async (_sessionID, text) => {
      said.push(text);
    },
  });
  return { flow, forms, calls: double.calls, created, said };
}

const reply = (formID: string, decision: string) => ({ type: "form.replied", formID, answer: { decision } });
const methods = (calls: Call[]) => calls.map((call) => call.method);
const withApproval = (calls: Call[]) => calls.filter((call) => typeof call.params.approvalHash === "string");
const cardText = (created: Array<Record<string, unknown>>): string => {
  const fields = created[0]?.fields as Array<{ description?: string }> | undefined;
  return fields?.[0]?.description ?? "";
};

describe("/ship arguments, remotes and readiness", () => {
  it("reads nothing (push and PR), a target with its live URL (deploy), or rollback with its three values", () => {
    expect(parseShipArgs("")).toEqual({ kind: "ship", target: null, liveUrl: null });
    expect(parseShipArgs("staging https://staging.example.com")).toEqual({ kind: "ship", target: "staging", liveUrl: "https://staging.example.com" });
    expect(parseShipArgs("rollback staging https://staging.example.com 4d2e1f0")).toEqual({
      kind: "rollback",
      target: "staging",
      liveUrl: "https://staging.example.com",
      previousSha: "4d2e1f0",
    });
  });

  it("refuses a deploy without its live URL, an unknown target, and a rollback without a commit, each with the usage", () => {
    expect(parseShipArgs("staging")).toMatchObject({ kind: "error" });
    expect(parseShipArgs("moon https://x.example.com")).toMatchObject({ kind: "error" });
    expect(parseShipArgs("rollback staging https://x.example.com zzz")).toMatchObject({ kind: "error" });
  });

  it("reads GitHub remotes in https and ssh forms, and nothing else", () => {
    expect(parseGitHubRemote("https://github.com/acme/app.git")).toEqual({ owner: "acme", repo: "app" });
    expect(parseGitHubRemote("git@github.com:acme/app.git")).toEqual({ owner: "acme", repo: "app" });
    expect(parseGitHubRemote("ssh://git@github.com/acme/app")).toEqual({ owner: "acme", repo: "app" });
    expect(parseGitHubRemote("https://gitlab.com/acme/app.git")).toBeNull();
    expect(parseGitHubRemote(null)).toBeNull();
  });

  it("a readiness reply that is not a readiness reads as null", () => {
    expect(readShipReadiness({ ready: "yes" })).toBeNull();
    expect(readShipReadiness(READY)?.branch).toBe("feature/checkout");
  });
});

describe("/ship blocked states: the fix in words, and no card (MUST 3)", () => {
  it("no remote: the fix is to add one, and no approval step is planned", async () => {
    const readiness = { ...READY, ready: false, remote: { name: "origin", url: null }, blockers: [{ code: "no_remote", message: "This repository has no git remote named origin.", fix: "Add one with: git remote add origin <your GitHub repository URL>, then run /ship again." }] };
    const { flow, calls, created } = setup({ readiness });
    const text = await flow.start("s1", "");
    expect(text).toContain("no git remote named origin");
    expect(text).toContain("git remote add origin");
    expect(created).toEqual([]);
    expect(methods(calls)).toEqual(["ship.readiness"]);
  });

  it("GitHub not signed in: the fix is gh auth login, and no card opens", async () => {
    const readiness = { ...READY, ready: false, githubSignedIn: false, blockers: [{ code: "no_github_auth", message: "GitHub is not signed in on this computer.", fix: "Run: gh auth login, then run /ship again." }] };
    const { flow, calls, created } = setup({ readiness });
    expect(await flow.start("s1", "")).toContain("gh auth login");
    expect(created).toEqual([]);
    expect(methods(calls)).toEqual(["ship.readiness"]);
  });

  it("a remote that is not on GitHub cannot open a pull request, so no card opens", async () => {
    const readiness = { ...READY, remote: { name: "origin", url: "https://gitlab.com/acme/app.git" } };
    const { flow, calls, created } = setup({ readiness });
    expect(await flow.start("s1", "")).toContain("is not a GitHub repository");
    expect(created).toEqual([]);
    expect(withApproval(calls)).toEqual([]);
  });
});

describe("/ship card and approval", () => {
  it("the card lists every step, and nothing external runs before Approve", async () => {
    const { flow, calls, created } = setup();
    const text = await flow.start("s1", "");
    expect(text).toBe("Waiting for your approval on the ship card. Nothing has been pushed, opened, or deployed yet.");
    expect(created).toHaveLength(1);
    expect(created[0]?.metadata).toEqual({ kind: "ef.ship" });
    const description = cardText(created);
    expect(description).toContain("Push branch feature/checkout to origin (commit 9f1c2aa0).");
    expect(description).toContain('Open a pull request "Add checkout totals" into main on acme/app.');
    expect(description).toContain("No deploy.");
    expect(description).toContain("Migrations: none recorded for this ship.");
    expect(methods(calls)).toEqual(["ship.readiness", "ship.push", "ship.openPr"]);
    expect(withApproval(calls)).toEqual([]);
  });

  it("Approve sends each step with its hash, unchanged, and reports the pushed branch and the pull request", async () => {
    const { flow, forms, calls, said } = setup();
    await flow.start("s1", "");
    await forms.onOpenCodeEvent(reply("form-1", APPROVE_SHIP));
    const approved = withApproval(calls);
    expect(approved.map((call) => [call.method, call.params.approvalHash])).toEqual([
      ["ship.push", "push-hash-1"],
      ["ship.openPr", "pr-hash-1"],
    ]);
    expect(said).toEqual(["Pushed feature/checkout to origin.\nOpened pull request https://github.com/acme/app/pull/12."]);
  });

  it("Not now pushes, opens and deploys nothing", async () => {
    const { flow, forms, calls, said } = setup();
    await flow.start("s1", "");
    await forms.onOpenCodeEvent(reply("form-1", NOT_NOW));
    expect(withApproval(calls)).toEqual([]);
    expect(said).toEqual(["Nothing was pushed, opened, or deployed."]);
  });

  it("a stale hash stops at the push: the pull request does not run, and the person is told to run /ship again", async () => {
    const { flow, forms, calls, said } = setup({ mismatchOn: "ship.push" });
    await flow.start("s1", "");
    await forms.onOpenCodeEvent(reply("form-1", APPROVE_SHIP));
    expect(methods(withApproval(calls))).toEqual(["ship.push"]);
    expect(said[0]).toContain("The push did not run");
    expect(said[0]).toContain("Run /ship again");
  });

  it("with a live URL, the card adds the deploy, and Approve deploys with its own hash", async () => {
    const { flow, forms, calls, created, said } = setup();
    await flow.start("s1", "staging https://staging.example.com");
    expect(cardText(created)).toContain("Deploy commit 9f1c2aa0 to staging at https://staging.example.com.");
    await forms.onOpenCodeEvent(reply("form-1", APPROVE_SHIP));
    expect(withApproval(calls).map((call) => [call.method, call.params.approvalHash])).toEqual([
      ["ship.push", "push-hash-1"],
      ["ship.openPr", "pr-hash-1"],
      ["ship.deploy", "deploy-hash-1"],
    ]);
    expect(said.at(-1)).toContain("Deployed commit 9f1c2aa0 to staging.");
  });
});

describe("/ship rollback: its own confirmation", () => {
  it("opens a separate card; Keep the deployment rolls nothing back", async () => {
    const { flow, forms, calls, created, said } = setup();
    const text = await flow.start("s1", "rollback staging https://staging.example.com 4d2e1f0");
    expect(text).toBe("Waiting for your answer on the rollback card for staging. Nothing has been rolled back yet.");
    expect(created[0]?.title).toBe("Roll back staging?");
    expect(cardText(created)).toContain("Rolls staging back from commit 9f1c2aa0 to 4d2e1f0 at https://staging.example.com.");
    expect(withApproval(calls)).toEqual([]);
    await forms.onOpenCodeEvent(reply("form-1", KEEP_DEPLOYMENT));
    expect(withApproval(calls)).toEqual([]);
    expect(said).toEqual(["Kept the deployment on staging. Nothing was rolled back."]);
  });

  it("Approve rollback runs the rollback once with its hash, unchanged", async () => {
    const { flow, forms, calls, said } = setup();
    await flow.start("s1", "rollback staging https://staging.example.com 4d2e1f0");
    await forms.onOpenCodeEvent(reply("form-1", APPROVE_ROLLBACK));
    expect(withApproval(calls).map((call) => [call.method, call.params.approvalHash])).toEqual([["ship.rollback", "rollback-hash-1"]]);
    expect(said).toEqual(["Rolled staging back to commit 4d2e1f0."]);
  });
});

describe("/ship command routing", () => {
  it("the command passes its argument to the flow and posts the words it returns", async () => {
    const { flow, created } = setup();
    const commands = new Map<string, { execute: (input: CommandInvocation) => Promise<void> }>();
    const spoken: string[] = [];
    const host = {
      ship: flow,
      ensureProject: async () => undefined,
      log: () => undefined,
      speak: async (_sessionID: string, outcome: { text: string }) => {
        spoken.push(outcome.text);
      },
    } as unknown as CommandHost;
    registerCommands({ add: (definition) => commands.set(definition.name, definition) } as never, host);
    await commands.get("ship")!.execute({ sessionID: "s1", prompt: "" });
    expect(created).toHaveLength(1);
    expect(spoken).toEqual(["Waiting for your approval on the ship card. Nothing has been pushed, opened, or deployed yet."]);
  });

  it("the approval card lists what a step does in plain words, one line each", () => {
    const text = describeShipPlan({
      repoPath: "C:/work/app",
      remote: "origin",
      branch: "feature/checkout",
      headSha: "9f1c2aa0e4b7d3c1a2b3c4d5e6f7a8b9c0d1e2f3",
      title: "Add checkout totals",
      base: "main",
      owner: "acme",
      repo: "app",
      target: null,
      liveUrl: null,
      push: { effectId: "a", requiredPayloadHash: "h1" },
      pr: { effectId: "b", requiredPayloadHash: "h2" },
      deploy: null,
    });
    expect(text.split("\n")).toHaveLength(5);
  });
});
