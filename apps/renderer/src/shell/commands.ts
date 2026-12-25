/**
 * Every command a dashboard button can send to the shell. Panels type `onCommand` with `DashboardCommand`, so a button
 * wired to a command the shell does not handle fails to compile instead of silently doing nothing.
 */
export const DASHBOARD_COMMANDS = [
  "plan-approve-start",
  "plan-approve-start-noinstall",
  "plan:forecast",
  "land:mine",
  "plan-retry",
  "pause-build",
  "resume-build",
  "runtime-probe",
  "sandbox-opt-in",
  "setup-git",
  "stop-build",
  "combination:start",
  "combination:export-handoff",
] as const;

/** Commands that carry an argument after the prefix. `projects:*` is handled by the All Projects surface. */
export type DashboardCommand =
  | (typeof DASHBOARD_COMMANDS)[number]
  | `plan-preset:${string}`
  | `permission:${"allow" | "deny"}:${string}`
  // Reads the page asks for itself; no button shows their progress.
  | "activity:load"
  | "budget:refresh"
  | "state:refresh"
  | `task:detail:${string}`
  | `task:log:${string}`
  | `task:humanfix:${string}`
  | `control:${string}`
  | "xray:scan"
  | "xray:cancel"
  | "diagnostics:check"
  | "diagnostics:preview"
  | "diagnostics:export"
  | `diagnostics:log:${string}`
  | `projects:${string}`;
