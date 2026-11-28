import fs from "node:fs";
import path from "node:path";
import { ciLoop } from "@ef-harness/ship-deploy";
import { git, gitAllowFail, listedFiles } from "./git-util.js";
import type { LinuxCaseRepairTrace } from "./types.js";

const PUSH_CAP = 3 as const;

export function classifyCiFailure(log: string, caseMismatch: boolean): string {
  if (caseMismatch && /TS2307|Cannot find module|Could not resolve/.test(log)) {
    return "class-2";
  }
  if (/secret .+ not set|Missing repository secret/i.test(log)) return "class-4";
  if (/503|ETIMEDOUT|ENOTFOUND|Service Unavailable/.test(log)) return "class-3";
  if (/already failing on .+base/i.test(log)) return "class-5";
  return "class-1";
}

export function repairPushAllowed(existingRepairPushes: number): boolean {
  return existingRepairPushes < PUSH_CAP;
}

export function acceptIndexCase(actual: readonly string[], desired: string): boolean {
  return actual.length === 1 && actual[0] === desired;
}

interface ResolvedImport {
  readonly ok: boolean;
  readonly match: string | null;
}

function resolveImport(
  tracked: readonly string[],
  importer: string,
  specifier: string,
  sensitive: boolean,
): ResolvedImport {
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(importer), specifier));
  const candidates = [base, `${base}.tsx`, `${base}.ts`, `${base}.jsx`, `${base}.js`];
  for (const candidate of candidates) {
    const match = tracked.find((file) =>
      sensitive ? file === candidate : file.toLowerCase() === candidate.toLowerCase(),
    );
    if (match) {
      return { ok: sensitive ? match === candidate : true, match };
    }
  }
  return { ok: false, match: null };
}

function write(repo: string, rel: string, text: string): void {
  const full = path.join(repo, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, text.replaceAll("\r\n", "\n"), "utf8");
}

function initRepo(repo: string): void {
  fs.mkdirSync(repo, { recursive: true });
  git(["init", "-b", "main"], repo);
}

function commitAll(repo: string, message: string): void {
  git(["add", "--", "."], repo);
  git(["commit", "-m", message], repo);
}

async function twoStepGitMv(repo: string, from: string, to: string): Promise<void> {
  const planned = new ciLoop.LinuxCaseSensitivityAutoRepair({
    listTrackedFiles: () => [from],
  }).planTwoStepCaseRename(from, to);
  if (planned.kind !== "two_step_git_mv" || planned.commands.length !== 2) {
    throw new Error("LinuxCaseSensitivityAutoRepair did not plan a two-step git mv");
  }
  await ciLoop.twoStepCaseRename(repo, from, to);
}

function brokenFilesystemRename(repo: string, from: string, to: string): void {
  fs.renameSync(path.join(repo, from), path.join(repo, to));
  // On a case-sensitive filesystem, `git add -A` records the new case.
  // The broken index is the committed path, which this rename does not update.
}

async function indexCaseScenario(parent: string, strategy: "two-step" | "filesystem" | "git-mv"): Promise<string> {
  const repo = path.join(parent, strategy);
  initRepo(repo);
  write(repo, "src/Header.tsx", "export const Header = 1;\n");
  commitAll(repo, "track mixed-case header");
  if (strategy === "two-step") {
    await twoStepGitMv(repo, "src/Header.tsx", "src/header.tsx");
  } else if (strategy === "filesystem") {
    brokenFilesystemRename(repo, "src/Header.tsx", "src/header.tsx");
  } else {
    gitAllowFail(["mv", "src/Header.tsx", "src/header.tsx"], repo);
  }
  const files = listedFiles(repo);
  return files[0] ?? "";
}

export async function certifyLinuxCaseRepair(parent: string, inject: readonly string[]): Promise<LinuxCaseRepairTrace> {
  const repo = path.join(parent, "import-mismatch");
  initRepo(repo);
  write(repo, "src/header.tsx", 'export function Header(): string {\n  return "header";\n}\n');
  write(repo, "src/app.tsx", 'import { Header } from "./Header";\nexport const view = Header();\n');
  commitAll(repo, "feature with case-mismatched import");
  const bare = path.join(parent, "import-mismatch.git");
  git(["init", "--bare", bare], parent);
  git(["remote", "add", "origin", bare], repo);
  git(["push", "origin", "main"], repo);

  const before = listedFiles(repo);
  const local = resolveImport(before, "src/app.tsx", "./Header", false);
  const linux = resolveImport(before, "src/app.tsx", "./Header", true);
  const log = "TS2307: Cannot find module './Header'";
  const failure = {
    jobName: "typecheck",
    logExcerpt: [log],
    commitSha: "local",
    baseBranch: "main",
    localVerificationPassed: true,
  };
  const triaged = new ciLoop.FiveClassCiTriager().classify(failure);
  const classification = triaged.operationalClass === "class_2_portability" ? "class-2" : triaged.operationalClass;
  const nested = new ciLoop.LinuxCaseSensitivityAutoRepair({
    listTrackedFiles: () => ["src/ui/Components/header.tsx", "src/header.tsx"],
  }).applyImportRewrite(
    "import { Header } from './Components/Header';",
    "./Components/Header",
    "src/ui/Components/header.tsx",
  );
  const nestedKept = nested === "import { Header } from './Components/header';";
  const appPath = path.join(repo, "src", "app.tsx");
  const rewritten = new ciLoop.LinuxCaseSensitivityAutoRepair({
    listTrackedFiles: () => before,
  }).applyImportRewrite(fs.readFileSync(appPath, "utf8"), "./Header", "src/header.tsx", "src/app.tsx");
  fs.writeFileSync(appPath, rewritten, "utf8");
  commitAll(repo, "rewrite import case for linux CI");
  git(["push", "origin", "main"], repo);
  const after = listedFiles(repo);
  const linuxAfter = resolveImport(after, "src/app.tsx", "./header", true);

  const store = new ciLoop.InMemoryShipRunStore();
  const shipRunId = "c79-case-repair";
  store.upsert(ciLoop.createShipRunRecord({ id: shipRunId }));
  const recorded: string[] = [];
  const loop = new ciLoop.BoundedCiRepairLoop({
    store,
    verifier: {
      async runFullSuite() {
        return { ok: true };
      },
    },
    scanner: {
      async scanCommitRange() {
        return [];
      },
    },
    ledger: {
      recordGitPush(effectId: string) {
        recorded.push(effectId);
      },
    },
  });
  const decision = loop.decideNext({ shipRunId, failure, prNumber: 1 });
  let ledgerApproved = false;
  let fourthPushRejected = false;
  if (decision.kind === "push_repair") {
    const pushed = await loop.executeRepairPush(shipRunId, "case-repair", decision.fingerprint);
    ledgerApproved = pushed.ok && recorded.length === 1;
    const machine = new ciLoop.ShipRunStateMachine(store);
    for (let attempt = 0; attempt < PUSH_CAP; attempt += 1) {
      machine.recordRepairPush(shipRunId, decision.fingerprint);
    }
    fourthPushRejected = loop.decideNext({ shipRunId, failure, prNumber: 1 }).kind === "escalate_human";
  }

  const twoStepIndexCase = await indexCaseScenario(parent, "two-step");
  const brokenIndexCase = await indexCaseScenario(parent, "filesystem");
  const singleStepGitMvIndexCase = await indexCaseScenario(parent, "git-mv");
  const forcedBroken = inject.includes("single-step-rename");
  const appliedRepairIndexCase = forcedBroken ? brokenIndexCase : twoStepIndexCase;
  const repairAccepted = acceptIndexCase([appliedRepairIndexCase], "src/header.tsx");
  const ciGreen =
    classification === "class-2" &&
    nestedKept &&
    linuxAfter.ok &&
    local.ok &&
    repairAccepted &&
    linux.ok === false &&
    ledgerApproved &&
    fourthPushRejected;

  return {
    classification,
    localWindowsVerification: local.ok ? "PASS" : "FAIL",
    linuxBefore: linux.ok ? "RESOLVED" : "TS2307",
    ciStatus: ciGreen ? "CI_GREEN" : "CI_RED",
    repairPushes: 1,
    pushCap: PUSH_CAP,
    fourthPushRejected,
    ledgerApproved,
    importBefore: "./Header",
    importAfter: "./header",
    repairStrategy: forcedBroken ? "filesystem-rename-plus-add" : "two-step-git-mv",
    twoStepIndexCase,
    appliedRepairIndexCase,
    brokenIndexCase,
    brokenRenameAccepted: acceptIndexCase([brokenIndexCase], "src/header.tsx"),
    singleStepGitMvIndexCase,
    gitMvSingleStepChangedIndex: singleStepGitMvIndexCase === "src/header.tsx",
  };
}
