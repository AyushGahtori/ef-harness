// The shared test kit. Every new test imports from here instead of writing its own daemon, git, clock or browser setup.
export { workspaceAliases, discoverWorkspacePackages, repoRoot, type WorkspaceAlias, type WorkspacePackage } from "./aliases.js";
export { tempDir, uniquePipe, cleanupTempDirs, removeTree, trackedTempDirs } from "./temp.js";
export { useTestClock, DEFAULT_CLOCK_START, type TestClock } from "./clock.js";
export {
  fakeGateway,
  fakeProbe,
  fakeProject,
  fakeAclPort,
  fakeRuntime,
  type FakeAclPort,
  type FakeGateway,
  type FakeGatewayCall,
  type FakeRuntime,
  type GatewayReply,
  type GatewayScript,
} from "./fakes.js";
export {
  inProcessDaemon,
  preloadDaemonBundle,
  RpcChannel,
  type BootTiming,
  type DaemonEvent,
  type EventFilter,
  type InProcessDaemonOptions,
  type TestDaemon,
} from "./daemon.js";
export { gitRepo, buildGitTemplate, runGit, GIT_SHAPES, type GitRepo, type GitShape } from "./git.js";
export { ensureDaemonBundle } from "./daemon-bundle.js";
export { measureShippedStart, type ShippedStart } from "./shipped-start.js";
export { newPage, type TestPage } from "./browser.js";
export { closeFusedApp, fusedApp, useStandInModel, type FusedApp } from "./fused-app.js";
export { FastTierViolation, GUARDED_SPAWN_FUNCTIONS } from "./violation.js";
export {
  BUDGET_LIMITS,
  summarizeBudget,
  tierWallViolation,
  mergeTimings,
  mergeLastRun,
  tierOfFile,
  type BudgetFile,
  type BudgetSummary,
  type BudgetViolation,
  type FileTiming,
  type LastRunFile,
  type TimingsFile,
  type Tier,
} from "./budget-reporter.js";
