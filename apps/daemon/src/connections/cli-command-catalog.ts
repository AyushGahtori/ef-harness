import { ANTIGRAVITY_MAX_WORKERS, ANTIGRAVITY_NOTICE } from "./cli-antigravity-policy.js";
import { batchCommandArgs } from "@ef-harness/governor";
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { OPENCODE_BUILD_MIN_VERSION } from "@ef-harness/shared-contracts";

/**
 * Centralized, versioned CLI Command Catalog for subscription-backed and API-backed CLIs.
 *
 * Covers every Windows edge case:
 * - Dynamic PATH refresh from Windows Registry (HKCU + HKLM) + well-known install directories so
 *   newly installed CLIs (Cursor, Codex, Copilot, Gemini, Claude) are found without restarting EF.
 * - Safe `.exe` / `.cmd` resolution on the PATH without `shell: true` (avoids DEP0190 & spaces bugs).
 * - Prompt delivery via stdin/temp-file (avoids Windows 8,191-char `cmd.exe` command-line limit).
 * - PowerShell `-ExecutionPolicy Bypass` for guided Windows installers.
 * - Primary + compatibility-fallback flags so vendor CLI flag renames degrade gracefully.
 */

/** Ids a signed-in backend no longer serves; a saved one gives way to the backend's default. */
export const RETIRED_SUBSCRIPTION_MODELS: ReadonlySet<string> = new Set([
  "gpt-4o",
  "gpt-4.1",
  "gpt-5",
  "o3",
  "o3-mini",
  "claude-sonnet-4",
  "claude-opus-4",
  "claude-3.7-sonnet",
  "claude-sonnet-4-20250514",
  "claude-opus-4-20250514",
  "claude-3-5-sonnet-latest",
  "claude-3-5-haiku-latest",
  "gemini-2.5-pro",
  "gemini-2.5-flash",
  "gemini-2.0-flash",
  "deepseek-chat",
  "deepseek-reasoner",
]);

/**
 * Ids OpenAI no longer serves to a ChatGPT sign-in (Codex CLI and "Sign in with ChatGPT"). Kept
 * apart from the set above because Cursor and Copilot still serve some of them.
 */
export const RETIRED_CHATGPT_MODELS: ReadonlySet<string> = new Set([
  "gpt-5.2",
  "gpt-5.3-codex",
  "gpt-5.3-codex-spark",
  "gpt-5.4",
  "gpt-5.4-mini",
  "gpt-5.5",
  "gpt-5.6-sol",
  "gpt-5.6-terra",
]);

/** What each signed-in backend uses when nothing (or a retired id) is saved. Local runtimes pick their own. */
export const SUBSCRIPTION_DEFAULT_MODELS: Readonly<Record<string, string>> = {
  cursor: "auto",
  codex: "gpt-6.2-sol",
  copilot: "claude-sonnet-5.6",
  gemini: "gemini-3.8-flash",
  "claude-code": "claude-sonnet-5-6",
  opencode: "deepseek/deepseek-flash",
  antigravity: "gemini-4-hydrogen-high",
  openai: "gpt-6.2-sol",
};

export type SubscriptionCliId = "cursor" | "codex" | "copilot" | "gemini" | "claude-code" | "opencode" | "antigravity";
export type ReasoningEffortLevel = "off" | "low" | "medium" | "high" | "max";

export interface CliInstallGuide {
  readonly windows: string;
  readonly macos: string;
  readonly linux: string;
  readonly steps: readonly string[];
  readonly docsUrl: string;
}

export interface CliStructuredArgsInput {
  readonly model?: string | undefined;
  readonly effort?: ReasoningEffortLevel | undefined;
  readonly schemaFilePath?: string | undefined;
  readonly schemaJson?: string | undefined;
  readonly compatFallback?: boolean | undefined;
  /** Continue this conversation. Only passed to a spec with `supportsResume`. */
  readonly resumeId?: string | undefined;
  /** The id a new conversation must take, for a CLI that does not print one (Copilot). */
  readonly newConversationId?: string | undefined;
  /** Where the CLI writes its token counts (Copilot). */
  readonly usageFilePath?: string | undefined;
}

export interface CliWorkerArgsInput {
  readonly model?: string | undefined;
  readonly effort?: ReasoningEffortLevel | undefined;
  readonly cwd: string;
  readonly compatFallback?: boolean | undefined;
  readonly resumeId?: string | undefined;
  readonly newConversationId?: string | undefined;
  readonly usageFilePath?: string | undefined;
}

export interface CliCommandSpec {
  readonly id: SubscriptionCliId;
  readonly displayName: string;
  readonly provider: string;
  readonly billingKind: "plan_allowance" | "api_key";
  readonly billingLabel: string;
  readonly authMode: "direct_oauth" | "cli_browser_login" | "api_key_only" | "opt_in_cli";
  readonly requiresOptIn: boolean;
  readonly policyNotice?: string;
  readonly binaries: readonly string[];
  readonly versionArgs: readonly string[];
  readonly authStatusArgs?: readonly string[];
  readonly loginCommand: { readonly bin: string; readonly args: readonly string[]; readonly note: string };
  readonly defaultModel: string;
  readonly models: readonly string[];
  readonly supportedEfforts: readonly ReasoningEffortLevel[];
  readonly defaultMaxConcurrency: number;
  readonly install: CliInstallGuide;
  readonly promptDelivery: "stdin" | "arg_dash";
  /** True only where the flag was confirmed against the CLI itself. */
  readonly supportsResume: boolean;
  /** What is written to stdin, when it is not the prompt itself. */
  readonly encodeStdin?: (prompt: string) => string;
  /** Added to every worker prompt. */
  readonly workerPromptNote?: string;
  /** Appended to a single-answer prompt, for a CLI that would rather go and do things. */
  readonly structuredPromptNote?: string;
  readonly streamFormat: "stream_json" | "json" | "text";
  readonly buildStructuredArgs: (input: CliStructuredArgsInput) => readonly string[];
  readonly buildWorkerArgs: (input: CliWorkerArgsInput) => readonly string[];
}

export interface CliProbeSnapshot {
  readonly id: SubscriptionCliId;
  readonly displayName: string;
  readonly provider: string;
  readonly billingKind: "plan_allowance" | "api_key";
  readonly billingLabel: string;
  readonly authMode: CliCommandSpec["authMode"];
  readonly requiresOptIn: boolean;
  readonly optedIn: boolean;
  readonly policyNotice: string | null;
  readonly installed: boolean;
  readonly resolvedBinary: string | null;
  readonly version: string | null;
  /** Set when this install works for chat but the build engine refuses its version. */
  readonly buildNote?: string;
  readonly signedIn: boolean;
  readonly authDetail: string;
  readonly status: "ready" | "needs_login" | "missing" | "opt_in_required";
  readonly defaultModel: string;
  readonly models: readonly string[];
  readonly supportedEfforts: readonly ReasoningEffortLevel[];
  readonly defaultMaxConcurrency: number;
  readonly install: CliInstallGuide;
  readonly loginCommandText: string;
  readonly loginNote: string;
  readonly probedAt: number;
}

function mapCodexEffort(effort?: ReasoningEffortLevel): string | null {
  if (!effort || effort === "off") return null;
  if (effort === "max") return "xhigh";
  return effort;
}

function mapCopilotEffort(effort?: ReasoningEffortLevel): string | null {
  if (!effort || effort === "off") return null;
  return effort;
}

function mapClaudeEffort(effort?: ReasoningEffortLevel): string | null {
  if (!effort || effort === "off") return null;
  return effort;
}

/** `opencode run --model` wants `provider/model`; anything else would stop the run before it starts. */
function openCodeModelRef(model: string | undefined): string | undefined {
  if (model === undefined || model.includes("/")) return model;
  return model.startsWith("deepseek") ? `deepseek/${model}` : undefined;
}

function copilotSessionArgs(
  compatFallback: boolean | undefined,
  resumeId: string | undefined,
  newId: string | undefined,
  usageFile: string | undefined,
): string[] {
  if (compatFallback) return [];
  const args: string[] = [];
  if (resumeId) args.push(`--resume=${resumeId}`);
  else if (newId) args.push(`--session-id=${newId}`);
  if (usageFile) args.push("--usage-output-file", usageFile);
  return args;
}

/** Used when `agy models` cannot be read. The effort is part of each id. */
const ANTIGRAVITY_MODELS: readonly string[] = [
  "gemini-4-hydrogen-high",
  "gemini-4-hydrogen-medium",
  "gemini-4-hydrogen-low",
  "gemini-4-hydrogen-xhigh",
  "gemini-4-carbon-high",
  "gemini-4-carbon-medium",
  "gemini-4-carbon-low",
  "gemini-4-neon-xhigh",
  "gemini-4-neon-high",
  "gemini-4-neon-medium",
  "gemini-4-neon-low",
  "gemini-helium-xhigh",
  "gemini-helium-high",
  "gemini-helium-medium",
  "gemini-helium-low",
  "gemini-pro-orchestrator",
  "claude-opus-5-5-high",
  "claude-opus-5-5-medium",
  "claude-opus-5-5-low",
  "claude-sonnet-5-5-high",
  "claude-sonnet-5-5-medium",
  "claude-sonnet-5-5-low",
];

/** The prompt goes to stdin as one NDJSON message: `-p` cannot carry a long one and fails when empty. */
function antigravityArgs(
  mode: "plan" | "accept-edits",
  model: string | undefined,
  effort: ReasoningEffortLevel | undefined,
  resumeId: string | undefined,
  schemaFilePath?: string,
): string[] {
  const args = ["--input-format", "stream-json", "--output-format", "stream-json", "--mode", mode];
  args.push("--print-timeout", "0", "--disable-slash-commands");
  if (model) args.push("--model", model);
  // An id that already names its effort must not be contradicted by a second setting.
  if (effort && effort !== "off" && !(model && /-(?:low|medium|high|xhigh)$/.test(model))) args.push("--effort", effort);
  if (resumeId) args.push("--conversation", resumeId);
  // A file, never the text: Windows limits the command line.
  if (schemaFilePath) args.push("--json-schema", schemaFilePath);
  return args;
}

/**
 * An `agy` model id names its effort, so a role's effort picks the sibling id (`gemini-4-hydrogen-low`). A model
 * with no such sibling is left as chosen.
 */
export function antigravityModelForEffort(model: string, effort: ReasoningEffortLevel): string {
  const named = /^(gemini-.+)-(low|medium|high|xhigh)$/.exec(model);
  if (!named || effort === "off") return model;
  const wanted = `${named[1]!}-${effort === "max" ? "xhigh" : effort}`;
  return ANTIGRAVITY_MODELS.includes(wanted) ? wanted : model;
}

export const CLI_COMMAND_CATALOG: Readonly<Record<SubscriptionCliId, CliCommandSpec>> = {
  cursor: {
    id: "cursor",
    displayName: "Cursor CLI",
    provider: "cursor",
    billingKind: "plan_allowance",
    billingLabel: "Cursor Plan Usage Pool",
    authMode: "cli_browser_login",
    requiresOptIn: false,
    binaries: ["agent", "cursor-agent"],
    versionArgs: ["--version"],
    authStatusArgs: ["status"],
    loginCommand: {
      bin: "agent",
      args: ["login"],
      note: "Opens Cursor in your browser to link your Cursor Pro / Business / Ultra subscription.",
    },
    defaultModel: "auto",
    models: [
      "auto",
      "composer-2.5",
      "claude-sonnet-5-thinking-high",
      "claude-opus-5-thinking-high",
      "gpt-5.3-codex",
      "gpt-5.3-codex-high",
      "gpt-5.6-sol-high",
      "gpt-5.2",
      "grok-4.7-high",
    ],
    supportedEfforts: ["off", "low", "medium", "high", "max"],
    defaultMaxConcurrency: 1,
    install: {
      windows: "irm 'https://cursor.com/install?win32=true' | iex",
      macos: "curl https://cursor.com/install -fsS | bash",
      linux: "curl https://cursor.com/install -fsS | bash",
      steps: [
        "Run the official Cursor CLI installer in PowerShell (installs `agent` & `cursor-agent`).",
        "Click Open Login Terminal (runs `agent login`) and approve in your browser.",
        "Click Verify & Test Turn — EF Harness will drive Planning, Architecture & Coding through Cursor CLI.",
      ],
      docsUrl: "https://cursor.com/docs/cli/overview",
    },
    promptDelivery: "stdin",
    // Cursor ships no package or source to check its resume flag against.
    supportsResume: false,
    streamFormat: "stream_json",
    buildStructuredArgs({ model, compatFallback }) {
      // Read-only `--mode ask` keeps Planning/Discovery/Architecture turns strictly non-mutating.
      const args = ["--print", "--trust"];
      if (!compatFallback) {
        args.push("--mode", "ask", "--output-format", "stream-json", "--stream-partial-output");
      } else {
        args.push("--output-format", "text");
      }
      if (model && model !== "auto") args.push("--model", model);
      return args;
    },
    buildWorkerArgs({ model, compatFallback }) {
      const args = ["--print", "--force", "--trust"];
      if (!compatFallback) {
        args.push("--output-format", "stream-json", "--stream-partial-output");
      } else {
        args.push("--output-format", "text");
      }
      if (model && model !== "auto") args.push("--model", model);
      return args;
    },
  },

  codex: {
    id: "codex",
    displayName: "OpenAI Codex CLI",
    provider: "openai",
    billingKind: "plan_allowance",
    billingLabel: "ChatGPT Plus / Pro Plan Allowance",
    authMode: "direct_oauth",
    requiresOptIn: false,
    binaries: ["codex"],
    versionArgs: ["--version"],
    authStatusArgs: ["login", "status"],
    loginCommand: {
      bin: "codex",
      args: ["login"],
      note: "Opens OpenAI ChatGPT sign-in in your browser using your ChatGPT Plus / Pro subscription.",
    },
    defaultModel: "gpt-6.2-sol",
    models: ["gpt-6.2-sol", "gpt-6.1-sol", "gpt-6.1-terra", "gpt-6-luna", "gpt-6-astra"],
    supportedEfforts: ["off", "low", "medium", "high", "max"],
    defaultMaxConcurrency: 2,
    install: {
      windows: "npm install -g @openai/codex",
      macos: "npm install -g @openai/codex",
      linux: "npm install -g @openai/codex",
      steps: [
        "Install the official Codex CLI via npm (`npm install -g @openai/codex`).",
        "Sign in via Continue with ChatGPT (browser OAuth) OR click Open Login Terminal (`codex login`).",
        "Click Verify & Test Turn — supports model selection & reasoning effort per stage.",
      ],
      docsUrl: "https://developers.openai.com/codex/cli",
    },
    promptDelivery: "stdin",
    supportsResume: true,
    streamFormat: "stream_json",
    buildStructuredArgs({ model, effort, schemaFilePath, compatFallback, resumeId }) {
      const args = ["exec", "--skip-git-repo-check", "--sandbox", "read-only"];
      if (!compatFallback) args.push("--json");
      if (model) args.push("--model", model);
      const mapped = mapCodexEffort(effort);
      if (mapped && !compatFallback) args.push("-c", `model_reasoning_effort="${mapped}"`);
      if (schemaFilePath && !compatFallback) args.push("--output-schema", schemaFilePath);
      // `exec` options go before the `resume` subcommand, which has no --sandbox of its own.
      if (resumeId) args.push("resume", resumeId);
      args.push("-");
      return args;
    },
    buildWorkerArgs({ model, effort, compatFallback, resumeId }) {
      const args = ["exec", "--skip-git-repo-check", "--sandbox", "workspace-write"];
      if (!compatFallback) args.push("--json");
      if (model) args.push("--model", model);
      const mapped = mapCodexEffort(effort);
      if (mapped && !compatFallback) args.push("-c", `model_reasoning_effort="${mapped}"`);
      // `exec` options go before the `resume` subcommand, which has no --sandbox of its own.
      if (resumeId) args.push("resume", resumeId);
      args.push("-");
      return args;
    },
  },

  copilot: {
    id: "copilot",
    displayName: "GitHub Copilot CLI",
    provider: "copilot",
    billingKind: "plan_allowance",
    billingLabel: "GitHub Copilot Plan Allowance",
    authMode: "direct_oauth",
    requiresOptIn: false,
    binaries: ["copilot"],
    versionArgs: ["--version"],
    authStatusArgs: ["--version"],
    loginCommand: {
      bin: "copilot",
      args: [],
      note: "Run `/login` inside Copilot CLI (or use one-click GitHub Device Login above).",
    },
    defaultModel: "claude-sonnet-5.6",
    models: ["claude-sonnet-5.6", "claude-opus-5.6", "claude-haiku-5.5", "gpt-6.2-sol", "gpt-6-luna"],
    supportedEfforts: ["off", "low", "medium", "high", "max"],
    defaultMaxConcurrency: 2,
    install: {
      windows: "winget install GitHub.Copilot",
      macos: "brew install copilot-cli",
      linux: "npm install -g @github/copilot",
      steps: [
        "Install GitHub Copilot CLI (`winget install GitHub.Copilot` or `npm install -g @github/copilot`).",
        "Sign in with GitHub Device Flow above OR open Copilot terminal and type `/login`.",
        "Click Verify & Test Turn to confirm your Copilot seat & model catalog.",
      ],
      docsUrl: "https://docs.github.com/en/copilot/how-tos/copilot-cli",
    },
    promptDelivery: "stdin",
    // `-p --resume` compacts the history before the turn, which loses file contents and breaks the cache.
    supportsResume: false,
    streamFormat: "text",
    buildStructuredArgs({ model, effort, compatFallback, resumeId, newConversationId, usageFilePath }) {
      const args = ["-s", ...copilotSessionArgs(compatFallback, resumeId, newConversationId, usageFilePath)];
      if (model && !compatFallback) args.push("--model", model);
      const mapped = mapCopilotEffort(effort);
      if (mapped && !compatFallback) args.push(`--reasoning-effort=${mapped}`);
      return args;
    },
    buildWorkerArgs({ model, effort, compatFallback, resumeId, newConversationId, usageFilePath }) {
      const args = ["--allow-all-tools", "-s", ...copilotSessionArgs(compatFallback, resumeId, newConversationId, usageFilePath)];
      if (model && !compatFallback) args.push("--model", model);
      const mapped = mapCopilotEffort(effort);
      if (mapped && !compatFallback) args.push(`--reasoning-effort=${mapped}`);
      return args;
    },
  },

  gemini: {
    id: "gemini",
    displayName: "Gemini CLI",
    provider: "gemini",
    billingKind: "plan_allowance",
    billingLabel: "Gemini CLI Quota (Opt-In)",
    authMode: "opt_in_cli",
    requiresOptIn: true,
    policyNotice:
      "Your Google login stays strictly inside your unmodified Gemini CLI. EF Harness never reads the Gemini CLI's saved sign-in. Google prohibits third-party tools from proxying Antigravity or Gemini OAuth tokens.",
    binaries: ["gemini"],
    versionArgs: ["--version"],
    loginCommand: {
      bin: "gemini",
      args: [],
      note: "Starts Gemini CLI in your terminal so you can sign in inside it. Personal Google accounts (also AI Pro and Ultra) can no longer use it.",
    },
    defaultModel: "gemini-3.8-flash",
    models: ["gemini-3.8-flash", "gemini-3.5-flash-lite", "gemini-3.1-pro-preview"],
    supportedEfforts: ["off", "low", "medium", "high"],
    defaultMaxConcurrency: 1,
    install: {
      windows: "npm install -g @google/gemini-cli",
      macos: "npm install -g @google/gemini-cli",
      linux: "npm install -g @google/gemini-cli",
      steps: [
        "Acknowledge the Google Gemini CLI policy toggle first.",
        "Install Gemini CLI (`npm install -g @google/gemini-cli`).",
        "Click Open Login Terminal (`gemini`) and sign in with a Gemini API key or a Code Assist Standard or Enterprise seat, then exit.",
        "Click Verify & Test Turn — EF Harness drives your local `gemini` binary over official headless/ACP mode.",
      ],
      docsUrl: "https://geminicli.com/docs/get-started/authentication/",
    },
    promptDelivery: "stdin",
    supportsResume: true,
    streamFormat: "stream_json",
    buildStructuredArgs({ model, compatFallback, resumeId }) {
      const args = ["-p", ""];
      if (!compatFallback) args.push("--output-format", "stream-json");
      if (model) args.push("--model", model);
      if (resumeId) args.push("--resume", resumeId);
      return args;
    },
    buildWorkerArgs({ model, compatFallback, resumeId }) {
      const args = ["-p", "", "--approval-mode", "yolo"];
      if (!compatFallback) args.push("--output-format", "stream-json");
      if (model) args.push("--model", model);
      if (resumeId) args.push("--resume", resumeId);
      return args;
    },
  },

  "claude-code": {
    id: "claude-code",
    displayName: "Claude Code CLI",
    provider: "anthropic",
    billingKind: "api_key",
    billingLabel: "Anthropic Console API Key",
    authMode: "api_key_only",
    requiresOptIn: false,
    policyNotice:
      "Per Anthropic Legal & Compliance terms, third-party harnesses use Claude Console API keys (stored in your OS DPAPI vault) rather than Claude.ai consumer plan OAuth tokens.",
    binaries: ["claude"],
    versionArgs: ["--version"],
    authStatusArgs: ["auth", "status"],
    loginCommand: {
      bin: "claude",
      args: ["auth", "login", "--console"],
      note: "Authenticates Claude Code with your Anthropic Console API account (or paste an `sk-ant-` key in API Keys).",
    },
    defaultModel: "claude-sonnet-5-6",
    models: ["claude-fable-5-2", "claude-opus-5-6", "claude-sonnet-5-6", "claude-haiku-5-5"],
    supportedEfforts: ["off", "low", "medium", "high", "max"],
    defaultMaxConcurrency: 2,
    install: {
      windows: "npm install -g @anthropic-ai/claude-code",
      macos: "npm install -g @anthropic-ai/claude-code",
      linux: "npm install -g @anthropic-ai/claude-code",
      steps: [
        "Paste your Anthropic Console API key (`sk-ant-...`) in the API Keys section.",
        "Optionally install Claude Code CLI (`npm install -g @anthropic-ai/claude-code`) if you want Claude Code as your worker runtime.",
        "Click Verify & Test Turn.",
      ],
      docsUrl: "https://code.claude.com/docs/en/cli-reference",
    },
    promptDelivery: "stdin",
    supportsResume: true,
    streamFormat: "stream_json",
    buildStructuredArgs({ model, effort, schemaJson, compatFallback, resumeId }) {
      const args = ["-p"];
      if (!compatFallback) {
        args.push("--output-format", "stream-json", "--verbose");
        if (schemaJson) args.push("--json-schema", schemaJson);
        const mapped = mapClaudeEffort(effort);
        if (mapped) args.push("--effort", mapped);
      } else {
        args.push("--output-format", "json");
      }
      if (model) args.push("--model", model);
      if (resumeId) args.push("--resume", resumeId);
      return args;
    },
    buildWorkerArgs({ model, effort, compatFallback, resumeId }) {
      const args = ["-p", "--output-format", "stream-json", "--verbose"];
      if (!compatFallback) args.push("--permission-mode", "acceptEdits");
      if (model) args.push("--model", model);
      const mapped = mapClaudeEffort(effort);
      if (mapped && !compatFallback) args.push("--effort", mapped);
      if (resumeId) args.push("--resume", resumeId);
      return args;
    },
  },

  opencode: {
    id: "opencode",
    displayName: "OpenCode CLI",
    provider: "opencode",
    billingKind: "api_key",
    billingLabel: "Uses Connected API Key",
    authMode: "api_key_only",
    requiresOptIn: false,
    binaries: ["opencode"],
    versionArgs: ["--version"],
    loginCommand: {
      bin: "opencode",
      args: ["auth", "login"],
      note: "Uses your connected EF Harness API keys automatically.",
    },
    defaultModel: "deepseek/deepseek-flash",
    models: ["deepseek/deepseek-flash", "deepseek/deepseek-v4-pro"],
    supportedEfforts: ["off", "low", "high", "max"],
    defaultMaxConcurrency: 4,
    install: {
      windows: "npm install -g opencode-ai",
      macos: "brew install opencode",
      linux: "curl -fsSL https://opencode.ai/install | bash",
      steps: [
        "Bundled with EF Harness automatically.",
        "Connect any API key (DeepSeek, OpenAI, Anthropic, Gemini, OpenRouter) to run.",
      ],
      docsUrl: "https://opencode.ai/docs",
    },
    promptDelivery: "stdin",
    supportsResume: true,
    streamFormat: "stream_json",
    buildStructuredArgs({ model, effort, compatFallback, resumeId }) {
      const args = ["run"];
      if (!compatFallback) args.push("--format", "json");
      const ref = openCodeModelRef(model);
      if (ref) args.push("--model", ref);
      if (effort && effort !== "off" && !compatFallback) args.push("--variant", effort);
      if (resumeId) args.push("--session", resumeId);
      return args;
    },
    buildWorkerArgs({ model, effort, compatFallback, resumeId }) {
      const args = ["run"];
      if (!compatFallback) args.push("--format", "json");
      const ref = openCodeModelRef(model);
      if (ref) args.push("--model", ref);
      if (effort && effort !== "off" && !compatFallback) args.push("--variant", effort);
      if (resumeId) args.push("--session", resumeId);
      return args;
    },
  },

  antigravity: {
    id: "antigravity",
    displayName: "Antigravity CLI",
    provider: "antigravity",
    billingKind: "plan_allowance",
    billingLabel: "Google AI Plan Quota (Opt-In)",
    authMode: "opt_in_cli",
    requiresOptIn: true,
    policyNotice: ANTIGRAVITY_NOTICE,
    binaries: ["agy"],
    versionArgs: ["--version"],
    loginCommand: {
      bin: "agy",
      args: [],
      note: "Starts Antigravity CLI in your terminal; sign in with your Google account inside it, then exit.",
    },
    defaultModel: "gemini-4-hydrogen-high",
    models: ANTIGRAVITY_MODELS,
    supportedEfforts: ["off", "low", "medium", "high", "max"],
    defaultMaxConcurrency: ANTIGRAVITY_MAX_WORKERS,
    install: {
      // Google's install command is not confirmed here, so the terminal only says where to get it: nothing is run.
      windows: "Write-Host 'Install Antigravity CLI from antigravity.google, then click Refresh Probes.'",
      macos: "echo 'Install Antigravity CLI from antigravity.google, then click Refresh Probes.'",
      linux: "echo 'Install Antigravity CLI from antigravity.google, then click Refresh Probes.'",
      steps: [
        "Turn on Antigravity CLI after reading Google's policy notice.",
        "Install Antigravity CLI from antigravity.google (the command is `agy`).",
        "Click Open Login Terminal (`agy`), sign in with your Google account, then exit.",
        "Click Verify & Test Turn.",
      ],
      docsUrl: "https://antigravity.google",
    },
    promptDelivery: "stdin",
    supportsResume: true,
    streamFormat: "stream_json",
    encodeStdin: (prompt) => `${JSON.stringify({ event: "user", message: { role: "user", content: prompt } })}\n`,
    workerPromptNote:
      "Only write and edit files. Do not run any shell command: it is refused and can end your turn. EF Harness runs the checks itself.",
    structuredPromptNote:
      "Answer from this message only. Do not use any tools, do not read or write any file and do not run any command: your reply is the whole result.",
    buildStructuredArgs({ model, effort, resumeId, schemaFilePath }) {
      return antigravityArgs("plan", model, effort, resumeId, schemaFilePath);
    },
    buildWorkerArgs({ model, effort, resumeId }) {
      return antigravityArgs("accept-edits", model, effort, resumeId);
    },
  },
};

export const SUBSCRIPTION_CLI_IDS: readonly SubscriptionCliId[] = [
  "cursor",
  "codex",
  "copilot",
  "gemini",
  "claude-code",
  "opencode",
  "antigravity",
];

function execAsync(
  command: string,
  args: readonly string[],
  options: { readonly timeoutMs?: number; readonly env?: NodeJS.ProcessEnv; readonly windowsVerbatimArguments?: boolean } = {},
): Promise<{ readonly exitCode: number; readonly stdout: string; readonly stderr: string }> {
  return new Promise((resolve) => {
    try {
      execFile(
        command,
        [...args],
        {
          encoding: "utf8",
          timeout: options.timeoutMs ?? 4_000,
          windowsHide: true,
          shell: false,
          windowsVerbatimArguments: options.windowsVerbatimArguments === true,
          env: options.env ?? process.env,
        },
        (error, stdout, stderr) => {
          const code =
            error === null
              ? 0
              : typeof (error as { code?: unknown }).code === "number"
                ? ((error as { code: number }).code)
                : 1;
          resolve({ exitCode: code, stdout: stdout ?? "", stderr: stderr ?? "" });
        },
      );
    } catch {
      resolve({ exitCode: 1, stdout: "", stderr: "" });
    }
  });
}

/**
 * Re-reads the live Windows user+system PATH from the registry plus common CLI install locations
 * so CLIs installed while EF Harness is open are detected immediately without a restart (W3).
 */
export async function buildRefreshedEnvPath(): Promise<string> {
  const currentPath = process.env.PATH ?? process.env.Path ?? "";
  if (process.platform !== "win32") return currentPath;
  const parts = new Set<string>(currentPath.split(";").filter((p) => p.trim().length > 0));
  const home = os.homedir();
  const localAppData = process.env.LOCALAPPDATA ?? path.join(home, "AppData", "Local");
  const appData = process.env.APPDATA ?? path.join(home, "AppData", "Roaming");
  const wellKnown = [
    path.join(appData, "npm"),
    path.join(localAppData, "Microsoft", "WinGet", "Links"),
    path.join(home, ".local", "bin"),
    path.join(home, ".cursor", "bin"),
    path.join(localAppData, "Programs", "cursor", "resources", "app", "bin"),
    path.join(localAppData, "Programs", "cursor"),
    path.join(home, ".bun", "bin"),
    path.join(localAppData, "agy", "bin"),
  ];
  for (const dir of wellKnown) {
    if (fs.existsSync(dir)) parts.add(dir);
  }
  try {
    const reg = await execAsync("powershell.exe", [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "[Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User')",
    ], { timeoutMs: 2_500 });
    if (reg.exitCode === 0 && reg.stdout.trim().length > 0) {
      for (const entry of reg.stdout.trim().split(";")) {
        const clean = entry.trim();
        if (clean.length > 0) parts.add(clean);
      }
    }
  } catch {
    // Fall back to existing PATH + well-known dirs.
  }
  return [...parts].join(";");
}

/**
 * Every file on `searchPath` that `name` can start, in the order of the path. EF looks itself: `where.exe` took over
 * 2.5 seconds on a busy PC, and an installed CLI then counted as missing.
 */
function programsOnPath(name: string, searchPath: string): string[] {
  const windows = process.platform === "win32";
  const endings = windows ? ["", ...(process.env.PATHEXT || ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean)] : [""];
  const found: string[] = [];
  for (const entry of searchPath.split(path.delimiter)) {
    const dir = entry.trim().replace(/^"(.*)"$/, "$1");
    if (!path.isAbsolute(dir)) continue;
    for (const ending of endings) {
      const file = path.join(dir, `${name}${ending}`);
      try {
        if (!fs.statSync(file).isFile()) continue;
        if (!windows) fs.accessSync(file, fs.constants.X_OK);
        found.push(file);
      } catch {
        // Not here.
      }
    }
  }
  return found;
}

/**
 * Resolves a CLI command safely on Windows (`.exe` preferred over `.cmd`/`.bat`) and Unix (W2).
 */
export async function resolveCliBinary(
  candidates: readonly string[],
  refreshedPath?: string,
): Promise<string | null> {
  for (const bin of candidates) {
    if (path.isAbsolute(bin) && fs.existsSync(bin)) return bin;
    const found = programsOnPath(bin, refreshedPath || (process.env.PATH ?? process.env.Path ?? ""));
    if (process.platform === "win32") {
      // Prefer native .exe, then .cmd/.bat, avoiding extensionless POSIX bash shims on Windows.
      const program = found.find((file) => /\.exe$/i.test(file)) ?? found.find((file) => /\.(?:cmd|bat)$/i.test(file));
      if (program) return program;
    }
    if (found[0]) return found[0];
  }
  return null;
}

let claudePerToken: boolean | undefined;

/** Reads how `claude auth status` says it is signed in: a per-token key spends real money, a plan does not. */
export function noteClaudeAuthStatus(output: string): boolean {
  claudePerToken = /"authMethod"\s*:\s*"(?:api_key|api_key_helper|third_party)"/.test(output);
  return claudePerToken;
}

/** Undefined until `claude auth status` has been read in this run. */
export const claudeBillsPerToken = (): boolean | undefined => claudePerToken;

/**
 * Builds a Node `spawn` / `execFile` invocation safe against Windows `.cmd` shims & Node DEP0190 (W2).
 */
export function buildSafeSpawnCommand(
  resolvedBinary: string,
  args: readonly string[],
): { readonly command: string; readonly args: string[]; readonly windowsVerbatimArguments: boolean } {
  if (process.platform === "win32" && /\.(?:cmd|bat)$/i.test(resolvedBinary)) {
    const comspec =
      process.env.ComSpec && process.env.ComSpec.trim().length > 0 ? process.env.ComSpec : "cmd.exe";
    // The line is quoted here, so it must be spawned as it is: a folder with spaces stays one path.
    return { command: comspec, args: batchCommandArgs(resolvedBinary, args), windowsVerbatimArguments: true };
  }
  return { command: resolvedBinary, args: [...args], windowsVerbatimArguments: false };
}

/** Why builds cannot use this install, or nothing when they can (or the version is unreadable). */
export function buildVersionNote(id: SubscriptionCliId, version: string): string | undefined {
  const found = /^(\d+)\.(\d+)\.(\d+)/.exec(version);
  if (id !== "opencode" || !found) return undefined;
  const floor = OPENCODE_BUILD_MIN_VERSION.split(".").map(Number);
  const parts = [found[1], found[2], found[3]].map(Number);
  const gap = parts.map((part, index) => part - (floor[index] ?? 0)).find((difference) => difference !== 0) ?? 0;
  if (gap >= 0) return undefined;
  return `Installed ${version}. Builds need OpenCode ${OPENCODE_BUILD_MIN_VERSION} or newer, so they use EF's built-in worker.`;
}

/**
 * Probes a single CLI binary for version and auth status using the refreshed PATH (0 tokens).
 */
export async function probeSubscriptionCli(
  id: SubscriptionCliId,
  options: {
    readonly optedIn?: boolean;
    readonly brokerHasAuth?: boolean;
    readonly refreshedPath?: string;
  } = {},
): Promise<CliProbeSnapshot> {
  const spec = CLI_COMMAND_CATALOG[id];
  const now = Date.now();
  const optedIn = !spec.requiresOptIn || options.optedIn === true;
  const loginCommandText = [spec.loginCommand.bin, ...spec.loginCommand.args].join(" ");

  if (!optedIn) {
    return {
      id: spec.id,
      displayName: spec.displayName,
      provider: spec.provider,
      billingKind: spec.billingKind,
      billingLabel: spec.billingLabel,
      authMode: spec.authMode,
      requiresOptIn: spec.requiresOptIn,
      optedIn: false,
      policyNotice: spec.policyNotice ?? null,
      installed: false,
      resolvedBinary: null,
      version: null,
      signedIn: false,
      authDetail: `Opt-in required before probing or launching ${spec.displayName}.`,
      status: "opt_in_required",
      defaultModel: spec.defaultModel,
      models: spec.models,
      supportedEfforts: spec.supportedEfforts,
      defaultMaxConcurrency: spec.defaultMaxConcurrency,
      install: spec.install,
      loginCommandText,
      loginNote: spec.loginCommand.note,
      probedAt: now,
    };
  }

  const effectivePath = options.refreshedPath ?? (await buildRefreshedEnvPath());
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: effectivePath,
    Path: effectivePath,
    NO_COLOR: "1",
    FORCE_COLOR: "0",
    CI: "1",
  };
  const resolved = await resolveCliBinary(spec.binaries, effectivePath);
  if (!resolved) {
    return {
      id: spec.id,
      displayName: spec.displayName,
      provider: spec.provider,
      billingKind: spec.billingKind,
      billingLabel: spec.billingLabel,
      authMode: spec.authMode,
      requiresOptIn: spec.requiresOptIn,
      optedIn: true,
      policyNotice: spec.policyNotice ?? null,
      installed: false,
      resolvedBinary: null,
      version: null,
      signedIn: options.brokerHasAuth === true,
      authDetail: `${spec.displayName} is not installed on PATH yet.`,
      status: "missing",
      defaultModel: spec.defaultModel,
      models: spec.models,
      supportedEfforts: spec.supportedEfforts,
      defaultMaxConcurrency: spec.defaultMaxConcurrency,
      install: spec.install,
      loginCommandText,
      loginNote: spec.loginCommand.note,
      probedAt: now,
    };
  }

  const verInv = buildSafeSpawnCommand(resolved, spec.versionArgs);
  const runAuthProbe = Boolean(spec.authStatusArgs && spec.authStatusArgs !== spec.versionArgs && id !== "gemini");
  const authInv = runAuthProbe && spec.authStatusArgs ? buildSafeSpawnCommand(resolved, spec.authStatusArgs) : null;
  const listModelsArgs = id === "cursor" ? ["--list-models"] : id === "antigravity" ? ["models"] : null;
  const listModelsInv = listModelsArgs ? buildSafeSpawnCommand(resolved, listModelsArgs) : null;
  const [verRes, authRes, listModelsRes] = await Promise.all([
    execAsync(verInv.command, verInv.args, { timeoutMs: 10_000, env, windowsVerbatimArguments: verInv.windowsVerbatimArguments }),
    authInv ? execAsync(authInv.command, authInv.args, { timeoutMs: 10_000, env, windowsVerbatimArguments: authInv.windowsVerbatimArguments }) : Promise.resolve(null),
    listModelsInv ? execAsync(listModelsInv.command, listModelsInv.args, { timeoutMs: 8_000, env, windowsVerbatimArguments: listModelsInv.windowsVerbatimArguments }) : Promise.resolve(null),
  ]);
  const verRaw = `${verRes.stdout}\n${verRes.stderr}`.trim();
  const isStubShim =
    verRes.exitCode !== 0 &&
    /was not found|not installed|run .* to install|install-copilot-cli/i.test(verRaw);
  if (isStubShim) {
    return {
      id: spec.id,
      displayName: spec.displayName,
      provider: spec.provider,
      billingKind: spec.billingKind,
      billingLabel: spec.billingLabel,
      authMode: spec.authMode,
      requiresOptIn: spec.requiresOptIn,
      optedIn: true,
      policyNotice: spec.policyNotice ?? null,
      installed: false,
      resolvedBinary: null,
      version: null,
      signedIn: options.brokerHasAuth === true,
      authDetail: `${spec.displayName} is not installed yet (only an empty IDE shim was found on PATH).`,
      status: "missing",
      defaultModel: spec.defaultModel,
      models: spec.models,
      supportedEfforts: spec.supportedEfforts,
      defaultMaxConcurrency: spec.defaultMaxConcurrency,
      install: spec.install,
      loginCommandText,
      loginNote: spec.loginCommand.note,
      probedAt: now,
    };
  }
  const verMatch = /\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/.exec(verRaw);
  const version = verMatch ? verMatch[0] : verRaw.split(/\r?\n/)[0]?.trim().slice(0, 48) || "installed";

  let signedIn = options.brokerHasAuth === true;
  let authDetail = signedIn ? "Authenticated via EF vault / OAuth." : "Installed. Sign in to activate.";

  if (id === "antigravity") {
    // The model list, not `agy usage`: EF does not poll the quota.
    signedIn = listModelsRes !== null && listModelsRes.exitCode === 0 && parseAntigravityModelsOutput(listModelsRes.stdout).length > 0;
    authDetail = signedIn
      ? "Signed in: `agy models` lists your models."
      : "Installed, but `agy models` listed nothing. Click Open Login Terminal and sign in.";
  } else if (authRes) {
    if (id === "claude-code" && authRes.exitCode === 0) noteClaudeAuthStatus(authRes.stdout);
    const out = `${authRes.stdout}\n${authRes.stderr}`.trim();
    const lower = out.toLowerCase();
    const explicitlyLoggedOut =
      /not logged in|unauthenticated|no credentials|please login|sign in required|logged out|missing api key/.test(lower);
    const explicitlyLoggedIn =
      authRes.exitCode === 0 &&
      !explicitlyLoggedOut &&
      (/logged in|authenticated|active|signed in|account|@/.test(lower) || lower.includes('"loggedin":true'));
    if (explicitlyLoggedIn) {
      signedIn = true;
      authDetail = out.split(/\r?\n/)[0]?.slice(0, 140) || "Signed in via CLI session.";
    } else if (explicitlyLoggedOut && !options.brokerHasAuth) {
      signedIn = false;
      authDetail = "CLI installed, but not logged in yet. Click Open Login Terminal.";
    }
  } else if (id === "gemini") {
    // Never read the Gemini CLI's own credential files (per Google policy); user confirms login via Test Turn.
    signedIn = options.brokerHasAuth === true;
    authDetail = "Gemini CLI installed. Complete Sign in with Google in its terminal, then click Test Turn.";
  }

  const discoveredModels =
    listModelsRes && listModelsRes.exitCode === 0
      ? (id === "antigravity" ? parseAntigravityModelsOutput : parseCursorListModelsOutput)(listModelsRes.stdout)
      : [];
  const models = discoveredModels.length > 0 ? discoveredModels : spec.models;

  return {
    id: spec.id,
    displayName: spec.displayName,
    provider: spec.provider,
    billingKind: spec.billingKind,
    billingLabel: spec.billingLabel,
    authMode: spec.authMode,
    requiresOptIn: spec.requiresOptIn,
    optedIn: true,
    policyNotice: spec.policyNotice ?? null,
    installed: true,
    resolvedBinary: resolved,
    version,
    ...(buildVersionNote(spec.id, version) ? { buildNote: buildVersionNote(spec.id, version)! } : {}),
    signedIn,
    authDetail,
    status: signedIn ? "ready" : "needs_login",
    defaultModel: spec.defaultModel,
    models,
    supportedEfforts: spec.supportedEfforts,
    defaultMaxConcurrency: spec.defaultMaxConcurrency,
    install: spec.install,
    loginCommandText,
    loginNote: spec.loginCommand.note,
    probedAt: now,
  };
}

export function parseCursorListModelsOutput(raw: string): readonly string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const rawLine of raw.split(/\r?\n/)) {
    const cleaned = rawLine.replace(/[\u200B-\u200D\uFEFF]/g, "").trim();
    if (!cleaned || /^available models$/i.test(cleaned) || cleaned.startsWith("Tip:")) continue;
    const match = /^([A-Za-z0-9][A-Za-z0-9._:-]{1,64})\s+-\s+/.exec(cleaned);
    const id = match?.[1]?.trim();
    if (id && !seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

/** `agy models` prints `id<TAB>label` lines after a "Fetching available models..." line. */
export function parseAntigravityModelsOutput(raw: string): readonly string[] {
  const ids = raw
    .split(/\r?\n/)
    .map((line) => /^([a-z0-9][a-z0-9.-]{1,64})\t/.exec(line.trim())?.[1])
    .filter((id): id is string => id !== undefined);
  return [...new Set(ids)];
}

/**
 * Launches a visible user terminal window to run an official CLI installer or interactive login
 * command (W4: uses PowerShell `-NoProfile -ExecutionPolicy Bypass` on Windows so default execution
 * policies never block official install scripts).
 */
export function launchVisibleTerminalCommand(input: {
  readonly commandText: string;
  readonly title: string;
  readonly cwd?: string;
  readonly onExit?: () => void;
}): { readonly launched: boolean; readonly commandText: string; readonly error?: string } {
  try {
    const cwd = input.cwd && fs.existsSync(input.cwd) ? input.cwd : os.homedir();
    if (process.platform === "win32") {
      const safeTitle = input.title.replace(/['"`$]/g, "");
      const script = `$Host.UI.RawUI.WindowTitle = '${safeTitle}'; Write-Host '=== ${safeTitle} ===' -ForegroundColor Cyan; Write-Host ''; ${input.commandText}; Write-Host ''; Write-Host 'When finished, close this window and return to EF Harness.' -ForegroundColor Green`;
      const child = spawn(
        "cmd.exe",
        [
          "/c",
          "start",
          safeTitle,
          "powershell.exe",
          "-NoProfile",
          "-ExecutionPolicy",
          "Bypass",
          "-NoExit",
          "-Command",
          script,
        ],
        { cwd, detached: true, stdio: "ignore", windowsHide: false },
      );
      child.on("close", () => input.onExit?.());
      child.unref();
      return { launched: true, commandText: input.commandText };
    }
    if (process.platform === "darwin") {
      const escaped = input.commandText.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
      const child = spawn(
        "osascript",
        ["-e", `tell application "Terminal" to do script "${escaped}"`],
        { cwd, detached: true, stdio: "ignore" },
      );
      child.on("close", () => input.onExit?.());
      child.unref();
      return { launched: true, commandText: input.commandText };
    }
    const child = spawn("x-terminal-emulator", ["-e", "sh", "-lc", `${input.commandText}; read -p 'Press Enter to close...'`], {
      cwd,
      detached: true,
      stdio: "ignore",
    });
    child.on("close", () => input.onExit?.());
    child.unref();
    return { launched: true, commandText: input.commandText };
  } catch (error) {
    return {
      launched: false,
      commandText: input.commandText,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
