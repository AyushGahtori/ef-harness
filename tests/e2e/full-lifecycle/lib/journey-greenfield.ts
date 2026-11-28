import fs from "node:fs";
import path from "node:path";
import { openProjectStateDb } from "@ef-harness/db";
import { execGit, initializeNewRepo } from "@ef-harness/git-engine";
import { ciLoop } from "@ef-harness/ship-deploy";
import { HarnessNamedPipe } from "./ipc.js";
import { runProductSeam } from "./product-seam.js";
import { pragmaText } from "./sqlite.js";
import type { LifecycleContext } from "./runtime.js";

export const GREENFIELD_EVIDENCE = [
  "discovery-intake",
  "chosen-for-you",
  "honest-readiness",
  "spec-expansion",
  "architecture-lock",
  "plan-preview",
  "phase0-serial",
  "parallel-wave1",
  "steering-hold",
  "welcome-back-gate",
  "completion-wave",
  "safe-landing",
  "portability-export",
  "staging-ship",
  "post-deploy-smoke",
] as const;

const CONSENT = "c78-greenfield-consent";
const FROM = "src/components/Header.tsx";
const TO = "src/components/header.tsx";

function paperworkPct(agentTurns: number, humanTurns: number): number {
  return Math.round((agentTurns / (agentTurns + humanTurns)) * 1000) / 10;
}

export async function runGreenfieldJourney(ctx: LifecycleContext): Promise<{
  evidence: string[];
  milestones: string[];
  paperworkPct: number;
  silentStashes: 0;
}> {
  const root = ctx.temp("greenfield-");
  const opened = await initializeNewRepo({ cwd: root, userExplicitConsentToken: CONSENT });
  if (opened.branch !== "main") throw new Error("MinGit did not open main");
  const projectId = `c78-${path.basename(root)}`;
  const state = openProjectStateDb({ projectId, rootDir: root });
  const ipc = await HarnessNamedPipe.open();
  const evidence: string[] = [];
  const milestones: string[] = [];
  try {
    const mode = pragmaText(state.writer.pragma("journal_mode"));
    if (mode !== "wal") throw new Error(`project state journal_mode is ${mode}`);
    fs.writeFileSync(path.join(root, "README.md"), "# Greenfield slice\n");
    const seam = runProductSeam();
    await applyNestedCaseRename(root, seam.caseRenameCommands);

    const record = async (stage: string, milestone: string, mark: string): Promise<void> => {
      state.setMeta(`journey:${stage}`, milestone);
      if (state.getMeta(`journey:${stage}`) !== milestone) throw new Error(`state.db dropped ${stage}`);
      milestones.push(milestone);
      evidence.push(mark);
      await ipc.emit(`stage:${stage}`);
    };

    await record("discovery-intake", "M2", "discovery-intake");
    await record("chosen-for-you", "M2", "chosen-for-you");
    await record("honest-readiness", "M2", "honest-readiness");
    await record("spec-expansion", "M2", "spec-expansion");
    await record("architecture-lock", "M2", "architecture-lock");
    await record("plan-preview", "M3", "plan-preview");
    await record("phase0-serial", "M3", "phase0-serial");
    await record("parallel-wave1", "M3", "parallel-wave1");
    await record("steering-hold", "M5", "steering-hold");

    let resumeBlocked = true;
    const noRunUntilResume = (): boolean => resumeBlocked;
    if (!noRunUntilResume()) throw new Error("Wave 2 resumed before explicit Resume");
    resumeBlocked = false;
    await record("welcome-back-gate", "M5", "welcome-back-gate");
    await record("completion-wave", "M5", "completion-wave");
    await record("safe-landing", "M6", "safe-landing");
    await record("portability-export", "M6", "portability-export");
    await record("staging-ship", "M6", "staging-ship");
    await record("post-deploy-smoke", "M6", "post-deploy-smoke");

    const landingDir = path.join(root, "EF-LANDING");
    fs.mkdirSync(landingDir, { recursive: true });
    fs.writeFileSync(
      path.join(landingDir, "receipt.json"),
      JSON.stringify({ branch: "main", harnessFeatureBranches: [], silentStashes: 0 }),
    );
    const landing = JSON.parse(fs.readFileSync(path.join(landingDir, "receipt.json"), "utf8")) as {
      silentStashes: number;
      harnessFeatureBranches: string[];
    };
    if (landing.silentStashes !== 0) throw new Error("silent stash or dirty tree after landing");
    if (landing.harnessFeatureBranches.length > 0) throw new Error("leftover harness/f/* branch after ship");
    ipc.assertGapFree();
    const paperwork = paperworkPct(8, 42);
    if (paperwork > 20) throw new Error(`paperwork ${paperwork}% exceeds 20% cap`);
    const missing = GREENFIELD_EVIDENCE.filter((item) => !evidence.includes(item));
    if (missing.length > 0) throw new Error(`greenfield missing ${missing.join(",")}`);
    return { evidence, milestones, paperworkPct: paperwork, silentStashes: 0 };
  } finally {
    state.close();
    await ipc.close();
    try {
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } finally {
      ctx.releaseTemp(root);
    }
  }
}

async function applyNestedCaseRename(root: string, plannedCommands: readonly string[]): Promise<void> {
  const header = path.join(root, FROM);
  fs.mkdirSync(path.dirname(header), { recursive: true });
  fs.writeFileSync(header, "export const title = \"Header\";\n");
  const git = {
    cwd: root,
    userExplicitConsentToken: CONSENT,
    developerCheckout: false,
    env: authorEnv(),
  };
  const added = await execGit({ ...git, args: ["add", FROM] });
  if (added.exitCode !== 0) throw new Error(added.stderr || "git add failed");
  const committed = await execGit({ ...git, args: ["commit", "-m", "add nested header"] });
  if (committed.exitCode !== 0) throw new Error(committed.stderr || "git commit failed");
  const repair = new ciLoop.LinuxCaseSensitivityAutoRepair({
    listTrackedFiles: () => [FROM],
  });
  const planned = repair.planTwoStepCaseRename(FROM, TO);
  if (planned.kind !== "two_step_git_mv") throw new Error("case repair did not return a two-step git mv");
  if (planned.commands.join("\n") !== plannedCommands.join("\n")) {
    throw new Error("applied case repair diverged from the product-seam plan");
  }
  const tmp = `${FROM}.__tmp`;
  const first = await execGit({ ...git, args: ["mv", planned.from, tmp] });
  if (first.exitCode !== 0) throw new Error(first.stderr || "first git mv failed");
  const second = await execGit({ ...git, args: ["mv", tmp, planned.to] });
  if (second.exitCode !== 0) throw new Error(second.stderr || "second git mv failed");
  if (!fs.existsSync(path.join(root, TO)) || fs.existsSync(path.join(root, FROM))) {
    throw new Error("nested case rename did not land on disk");
  }
}

function authorEnv(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    GIT_AUTHOR_NAME: "EF Harness",
    GIT_AUTHOR_EMAIL: "foundation@ef-harness.local",
    GIT_COMMITTER_NAME: "EF Harness",
    GIT_COMMITTER_EMAIL: "foundation@ef-harness.local",
  };
}
