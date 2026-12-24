// covers: AREA-PLAN — a second start of the setup: a moved branch stays certified, lost work is done again
import { afterEach, describe, expect, it } from "vitest";

import { LocalPhase0RecipeGenerator } from "../../src/phase0/catalog.js";
import { Phase0ExecutionController } from "../../src/phase0/controller.js";
import { LocalDeterministicGraphCompiler } from "../../src/phase0/graph-port.js";
import { runGit, writeTree } from "../../src/phase0/git-repo.js";
import { buildGate0Receipt } from "../../src/phase0/schema.js";
import type { FoundationGate0Verifier, Gate0Evaluation } from "../../src/phase0/verifier.js";
import { countingWorker, openStack, type OpenedStack } from "./support.js";

const opened: OpenedStack[] = [];

afterEach(async () => {
  for (const stack of opened.splice(0)) await stack.cleanup();
});

const request = { projectId: "web", projectKind: "web_saas" } as const;
const ALL = ["P0.1", "P0.2", "P0.3", "P0.4", "P0.5", "P0.6", "P0.7", "P0.8"];

/** The real repo, store and installer; the gate's commands need a sandbox, so its answer is given. */
async function setUp() {
  const openedStack = await openStack("redo");
  opened.push(openedStack);
  const { repo, store, installer } = openedStack.stack;
  const counted = countingWorker();
  const gate = { status: "PASS" as "PASS" | "FAIL", runs: 0 };
  const verifier = {
    async verify(): Promise<Gate0Evaluation> {
      gate.runs += 1;
      return {
        status: gate.status, commands: [], checks: [], failingTaskId: null, failureKind: gate.status === "PASS" ? null : "lockfile_nondeterministic",
        detail: "", installedDependenciesHash: "h", templateDbHash: "t", exposedExportsMap: {}, screenshotCasIds: [],
        styleguideThumbnail: null, quarantine: [], leakedPids: [], secretPaths: [],
      } as unknown as Gate0Evaluation;
    },
  } as unknown as FoundationGate0Verifier;
  const controller = new Phase0ExecutionController({
    repo, store, installer, verifier, worker: counted.worker,
    generator: new LocalPhase0RecipeGenerator(),
    compiler: new LocalDeterministicGraphCompiler(),
    baseline: null,
    human: { escalate: () => undefined },
    downloader: { request: () => undefined },
    slotsRoot: `${openedStack.root}-slots`,
  });
  return { root: openedStack.root, repo, store, controller, counted, gate };
}

describe("running the setup again", () => {
  it("stays certified when the branch only moved on, even after a later failed receipt", async () => {
    const { root, repo, store, controller, counted, gate } = await setUp();
    const first = await controller.run(request);
    expect(first.status).toBe("gate0_pass");
    await writeTree(root, { "pnpm-lock.yaml": "completed after the setup\n" });
    const head = await repo.commitAll(root, "chore: project setup");
    store.saveReceipt(
      buildGate0Receipt({
        projectId: "web", status: "FAIL", integrationSha: head, repairAttempts: 2, commands: [], checks: [], failingTaskId: "P0.1",
        failureKind: "lockfile_nondeterministic", styleguideThumbnail: null, escalated: false, quarantine: [], recordedAt: Date.now() + 1,
      }),
    );
    gate.status = "FAIL";

    const again = await controller.run(request);

    expect(again.status).toBe("gate0_pass");
    expect(again.receipt?.integrationSha).toBe(first.integrationSha);
    expect(again.integrationSha).toBe(head);
    expect(gate.runs).toBe(1);
    expect(counted.calls).toHaveLength(8);
    expect(await controller.isWave1Unlocked("web")).toBe(false);
  });

  it("does every task again when its commit is gone from the branch", async () => {
    const { root, repo, store, controller, counted } = await setUp();
    const initial = await repo.head();
    await controller.run(request);
    await runGit(root, ["reset", "--hard", initial]);

    const again = await controller.run(request);

    expect(again.status).toBe("gate0_pass");
    expect(counted.calls).toHaveLength(16);
    expect(again.completedTaskIds).toEqual(ALL);
    expect(ALL.map((id) => store.getTask("web", id)?.attempt)).toEqual(ALL.map(() => 2));
    for (const id of ALL) expect(await repo.isAncestor(store.getTask("web", id)!.integrationSha!)).toBe(true);
  });

  it("accepts files that are already there when the same work sits in another commit", async () => {
    const { root, controller } = await setUp();
    await controller.run(request);
    // Squash the whole history: same files, none of the old commits.
    const squashed = (await runGit(root, ["commit-tree", "HEAD^{tree}", "-m", "squashed"])).stdout.trim();
    await runGit(root, ["reset", "--hard", squashed]);

    const again = await controller.run(request);

    expect(again.status).toBe("gate0_pass");
    expect(again.completedTaskIds).toEqual(ALL);
  });
});
