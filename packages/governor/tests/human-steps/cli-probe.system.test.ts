// covers: AREA-EXEC — CLI probes on the real machine: node and git versions pass, a too-old minimum fails (real binaries)
import { expect, it } from "vitest";
import { openHumanSteps } from "../../src/human-steps/index.js";

it("probes the real local node and git binaries and enforces semver", async () => {
  const runtime = openHumanSteps({ now: () => 40 });
  const node = runtime.createStep({
    stepType: "cli_auth",
    title: "Node",
    plainEnglishInstructions: ["Node 18 or newer is required."],
    probeSpec: { kind: "cli_tool", tool: "node", minimumVersion: "18.0.0", checkAuth: false },
    blockingTaskIds: ["T-node"],
  });
  const nodeResult = await runtime.checkAgain(node.stepId);
  expect(nodeResult.outcome).toBe("pass");
  expect(nodeResult.evidence.tool).toBe("node");
  expect(runtime.store.require(node.stepId).status).toBe("verified");
  expect(runtime.store.holdsFor("T-node")).toEqual([]);

  const git = runtime.createStep({
    stepType: "cli_auth",
    title: "Git",
    plainEnglishInstructions: ["Git is required."],
    probeSpec: { kind: "cli_tool", tool: "git", minimumVersion: "2.0.0", checkAuth: false },
    blockingTaskIds: ["T-git"],
  });
  const gitResult = await runtime.checkAgain(git.stepId);
  expect(gitResult.outcome).toBe("pass");
  expect(String(gitResult.evidence.version)).toMatch(/^\d+\.\d+\.\d+$/);

  const ancient = runtime.createStep({
    stepType: "cli_auth",
    title: "Ancient node",
    plainEnglishInstructions: ["This minimum is intentionally unreachable."],
    probeSpec: { kind: "cli_tool", tool: "node", minimumVersion: "99.0.0", checkAuth: false },
    blockingTaskIds: ["T-old"],
  });
  const tooOld = await runtime.checkAgain(ancient.stepId);
  expect(tooOld.code).toBe("BELOW_MINIMUM");
  expect(runtime.store.require(ancient.stepId).status).toBe("failed");
  runtime.close();
});
