import type { RuntimeSnapshotSection } from "@ef-harness/shared-contracts/packets/build-pipeline-rpc.js";

export type StatusTone = "emerald" | "amber" | "rose" | "grey";

export interface CodingToolStatus {
  readonly tone: StatusTone;
  readonly badge: string;
  readonly headline: string;
  readonly detail: string;
}

export const RUNTIME_NAMES: Readonly<Record<RuntimeSnapshotSection["activeRuntime"], string>> = {
  opencode: "OpenCode (coding tool)",
  codex: "Codex",
  copilot: "GitHub Copilot",
  cursor: "Cursor",
  "claude-code": "Claude Code",
  gemini: "Gemini",
  antigravity: "Antigravity",
  "worker-loop": "EF's built-in worker",
  none: "No coding tool",
};

/**
 * One honest sentence about the coding tool. Green only when the probe says installed, able to take instructions, and
 * passed the conformance checks; anything unknown is grey "Not checked yet", never green.
 */
export function codingToolStatus(runtime: RuntimeSnapshotSection | null): CodingToolStatus {
  const probe = runtime?.probe ?? null;
  if (!runtime || !probe) {
    return {
      tone: "grey",
      badge: "Not checked yet",
      headline: "The coding tool has not been checked",
      detail: "Press Check coding tool to look for one on this computer.",
    };
  }
  if (runtime.fallbackActive) {
    return {
      tone: "amber",
      badge: "Using built-in worker",
      headline: "Using EF's built-in worker",
      detail: `Because: ${runtime.fallbackNotice ?? probe.message}`,
    };
  }
  if (!probe.installed || probe.status === "missing") {
    return {
      tone: "grey",
      badge: "Not installed",
      headline: "OpenCode (coding tool) is not installed",
      detail: "Install it with: npm install -g opencode-ai, then press Check coding tool.",
    };
  }
  if (probe.status === "version_too_old") {
    return {
      tone: "amber",
      badge: "Too old",
      headline: `Installed ${probe.version ?? "version unknown"}, which is too old for builds`,
      detail: probe.message,
    };
  }
  if (probe.status !== "ready" || !probe.supportsAcp || probe.trust !== "conformance_verified") {
    return { tone: "rose", badge: "Blocked", headline: "This coding tool cannot be used", detail: probe.message };
  }
  return {
    tone: "emerald",
    badge: "Ready",
    headline: `${RUNTIME_NAMES[runtime.activeRuntime]}${probe.version ? ` ${probe.version}` : ""} is ready`,
    detail: probe.message,
  };
}
