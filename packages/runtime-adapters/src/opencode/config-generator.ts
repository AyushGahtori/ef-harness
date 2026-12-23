import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { OpenCodeAdapterError } from "./errors.js";
import { evaluatePermission } from "./permission-rules.js";
import { assertLoopbackUrl, OPENAI_COMPATIBLE_KEY_ENV, providerEnv } from "./provider-route.js";
import type { ExecutionMode, LeasedMcpAttachment, ProviderConnection } from "./types.js";

export interface OpenCodeTools {
  readonly bash: boolean;
  readonly webfetch: false;
  readonly websearch: false;
  readonly edit?: false;
  readonly write?: false;
}

export interface OpenCodeMcpServer {
  readonly type: "remote";
  readonly url: string;
  readonly enabled: true;
  readonly headers: { readonly Authorization: string };
}

export interface OpenCodeV2PermissionRule {
  readonly action: string;
  readonly resource: string;
  readonly effect: "allow" | "deny" | "ask";
}

export interface OpenCodeConfigDocument {
  readonly $schema: "https://opencode.ai/config.json";
  readonly plugins: readonly string[];
  readonly compaction: { readonly auto: false };
  readonly tools: OpenCodeTools;
  readonly permissions: readonly OpenCodeV2PermissionRule[];
  readonly mcp: { readonly "ef-harness": OpenCodeMcpServer };
  readonly model: string;
  readonly provider: Readonly<
    Record<
      string,
      | { readonly settings: { readonly baseURL: string } }
      | {
          readonly npm: "@ai-sdk/openai-compatible";
          readonly options: { readonly baseURL: string; readonly apiKey: string };
          readonly models: Readonly<Record<string, Record<string, never>>>;
        }
    >
  >;
}

export interface GeneratedOpenCodeConfig {
  readonly configDir: string;
  readonly configPath: string;
  readonly document: OpenCodeConfigDocument;
  readonly env: Record<string, string>;
  readonly providerEnv: Record<string, string>;
}

export interface GenerateConfigInput {
  readonly configDir: string;
  readonly worktreePath: string;
  readonly mode: ExecutionMode;
  readonly connection: ProviderConnection;
  readonly mcp: LeasedMcpAttachment;
  readonly userConfig?: unknown;
  readonly repoConfig?: unknown;
  readonly preservePaths?: readonly string[];
  /** The owner allowed package installs for this project. When not, the install commands are refused outright. */
  readonly packageInstallAllowed?: boolean;
}

const PERSONAL_CONFIG_TAIL = path.join(".config", "opencode");

export function resolveEffectiveOpenCodeConfig(input: {
  readonly ephemeral: OpenCodeConfigDocument;
  readonly repoConfig: unknown;
  readonly userConfig: unknown;
}): OpenCodeConfigDocument {
  void input.repoConfig;
  void input.userConfig;
  return input.ephemeral;
}

function assertOutsidePersonalConfig(configDir: string): void {
  const resolved = path.resolve(configDir);
  const personal = path.resolve(path.join(os.homedir(), PERSONAL_CONFIG_TAIL));
  const relative = path.relative(personal, resolved);
  const inside = relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
  if (inside) {
    throw new OpenCodeAdapterError(
      "personal_config",
      "OPENCODE_CONFIG_DIR must not be the developer's personal runtime config directory",
    );
  }
}

function assertOutsideWorktree(configDir: string, worktreePath: string): void {
  const relative = path.relative(path.resolve(worktreePath), path.resolve(configDir));
  const inside = relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
  if (inside) {
    throw new OpenCodeAdapterError("config_dir_inside_worktree", "OPENCODE_CONFIG_DIR must sit outside the worktree");
  }
}

function readPreserve(paths: readonly string[]): Map<string, string> {
  const snapshot = new Map<string, string>();
  for (const file of paths) {
    snapshot.set(path.resolve(file), fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "");
  }
  return snapshot;
}

function assertPreserve(snapshot: Map<string, string>): void {
  for (const [file, before] of snapshot) {
    const after = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
    if (after !== before) {
      throw new OpenCodeAdapterError("personal_config", `refusing to mutate ${file}`);
    }
  }
}

function assertInvariants(document: OpenCodeConfigDocument): void {
  const permission = document.permissions;
  const checks: ReadonlyArray<readonly [string, string, "allow" | "ask" | "deny"]> = [
    ["shell", "node --version", "allow"],
    ["shell", "git push origin main", "ask"],
    ["shell", "rm -rf ./dist", "allow"],
    ["shell", "rm -rf ../x", "ask"],
    ["shell", "npm publish", "ask"],
    ["shell", "git config --global user.name x", "deny"],
    ["webfetch", "https://evil.com", "deny"],
    ["websearch", "query", "deny"],
    ["external_directory", "/etc/passwd", "deny"],
    ["doom_loop", "repeat", "deny"],
  ];
  for (const [action, resource, expected] of checks) {
    if (evaluatePermission(permission, action, resource) !== expected) {
      throw new OpenCodeAdapterError("permission_invariant", `${action} ${resource} is not ${expected}`);
    }
  }
  if (document.compaction.auto !== false) {
    throw new OpenCodeAdapterError("permission_invariant", "silent auto-compaction must stay disabled");
  }
  const mcpNames = Object.keys(document.mcp);
  if (mcpNames.length !== 1 || mcpNames[0] !== "ef-harness") {
    throw new OpenCodeAdapterError("mcp_invariant", "only the leased ef-harness MCP server may be attached");
  }
}

const CREDENTIAL_READ_DENIES = [
  "**/.ssh/**",
  "**/.aws/**",
  "**/.gnupg/**",
  "**/.git-credentials",
  "**/.netrc",
  "**/.npmrc",
  "**/.pypirc",
  "**/.env",
  "**/.env.*",
] as const;
/** Templates carry no secrets, so they stay readable after the broader .env deny above. */
const CREDENTIAL_READ_ALLOWS = ["**/.env.example", "**/.env.sample", "**/.env.template"] as const;
/*
 * SHELL RULE TABLE (planner decision, WORKTREE-ISOLATION-PLAN section 3). The fork's bash tool is permission action
 * "shell"; each resource is a parsed command prefix such as "git push <args>". The last matching rule wins, so the
 * table order is the policy (see permissionRulesFor):
 *   1. allow every command (coding agents run builds and tests without a prompt);
 *   2. ask before pushing, publishing, and network fetches that can feed a shell or an interpreter (SHELL_ASK_RULES);
 *   3. ask before a remove aimed outside the worktree: absolute POSIX paths, drive letters, home, variables, and
 *      Windows environment variables (RM_OUTSIDE_ASK_RULES);
 *   4. allow a remove inside this agent's own worktree (absolute form), then ask again on any ".." traversal;
 *   5. deny global git config changes (SHELL_DENY_RULES).
 * Relative removes inside the worktree (rm -rf ./dist) match no ask rule and run without a prompt.
 * Trade-off: the match is textual. A remove is asked whether or not it is recursive, because "rm" flags can come in any
 * order; a target written through a variable other than $ or % is not seen. Credential reads are covered by the read
 * rules and by external_directory (a shell command naming a path outside the worktree is an external-directory request).
 */
export const SHELL_ASK_RULES = [
  "git push**",
  "npm publish**",
  "pnpm publish**",
  "curl**",
  "wget**",
  "iwr**",
  "irm**",
  "Invoke-WebRequest**",
  "Invoke-RestMethod**",
  "iex**",
  "Invoke-Expression**",
] as const;
/** Absolute POSIX root, home, environment-variable forms, and every drive letter (both cases). */
const OUTSIDE_TARGETS = [
  "/**",
  "~**",
  "$**",
  "%**",
  ...Array.from("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz", (letter) => `${letter}:**`),
] as const;
export const RM_OUTSIDE_ASK_RULES = OUTSIDE_TARGETS.flatMap((target) => [`rm * ${target}`, `Remove-Item * ${target}`]);
/** Any ".." path segment, asked again after the worktree allow so a traversal out of the worktree still asks. */
export const RM_TRAVERSAL_ASK_RULES = ["rm * **..**", "Remove-Item * **..**"] as const;
export const SHELL_DENY_RULES = ["git config --global**"] as const;
/**
 * Refused, not asked, while the owner has not allowed installs: a question would hold the agent until it times out.
 * The task brief tells the agent what to do instead.
 */
export const INSTALL_DENY_RULES = [
  ...["npm", "pnpm", "yarn", "bun"].flatMap((manager) => [
    ...["install", "add", "ci", "update", "upgrade"].map((verb) => `${manager} ${verb}**`),
    `${manager} i`,
    `${manager} i **`,
  ]),
  "yarn",
  "pip install**",
  "pip3 install**",
] as const;

/**
 * A pattern that starts with a leading any-directory glob is also written without it: the binary may evaluate a
 * worktree-relative path (".env"), which the leading-glob form does not match.
 */
function withRelativeForm(pattern: string): string[] {
  return pattern.startsWith("**/") ? [pattern, pattern.slice(3)] : [pattern];
}

/** The worktree as a glob root: forward slashes, no trailing slash. A "*" in the path would be read as a wildcard. */
function worktreeGlobOf(worktreePath: string): string {
  const normalized = path.resolve(worktreePath).replaceAll("\\", "/").replace(/\/+$/, "");
  if (normalized.includes("*")) {
    throw new OpenCodeAdapterError("permission_invariant", "the worktree path contains a glob character (*)");
  }
  return normalized;
}

/**
 * Edit or write rules for one agent. The last matching rule wins, so the order is the policy:
 * relative paths resolve inside the worktree, paths that climb out (..), other drives and POSIX absolute paths are
 * denied, and this agent's own worktree (absolute) is allowed last. Edits inside the worktree run without a prompt
 * (planner decision: an ask on every edit would stall autonomous builds). Stripped mode denies every edit.
 */
function fileScopeRules(action: "edit" | "write", worktreeGlob: string, stripped: boolean): OpenCodeV2PermissionRule[] {
  const deny = (resource: string): OpenCodeV2PermissionRule => ({ action, resource, effect: "deny" });
  if (stripped) return [deny("*")];
  return [
    deny("*"),
    { action, resource: "**", effect: "allow" },
    deny("**/../**"),
    deny("*:/**"),
    deny("/**"),
    { action, resource: `${worktreeGlob}/**`, effect: "allow" },
  ];
}

/** The generated permission list for one agent session. */
export function permissionRulesFor(worktreePath: string, stripped: boolean, packageInstallAllowed = false): OpenCodeV2PermissionRule[] {
  const worktreeGlob = worktreeGlobOf(worktreePath);
  return [
    { action: "shell", resource: "*", effect: "allow" },
    ...SHELL_ASK_RULES.map((resource): OpenCodeV2PermissionRule => ({ action: "shell", resource, effect: "ask" })),
    ...RM_OUTSIDE_ASK_RULES.map((resource): OpenCodeV2PermissionRule => ({ action: "shell", resource, effect: "ask" })),
    // Removes inside this agent's own worktree (absolute form) are allowed; a traversal out of it is asked again.
    { action: "shell", resource: `rm * ${worktreeGlob}/**`, effect: "allow" },
    { action: "shell", resource: `Remove-Item * ${worktreeGlob}/**`, effect: "allow" },
    ...RM_TRAVERSAL_ASK_RULES.map((resource): OpenCodeV2PermissionRule => ({ action: "shell", resource, effect: "ask" })),
    ...SHELL_DENY_RULES.map((resource): OpenCodeV2PermissionRule => ({ action: "shell", resource, effect: "deny" })),
    ...(packageInstallAllowed ? [] : INSTALL_DENY_RULES).map((resource): OpenCodeV2PermissionRule => ({ action: "shell", resource, effect: "deny" })),
    { action: "webfetch", resource: "*", effect: "deny" },
    { action: "websearch", resource: "*", effect: "deny" },
    { action: "external_directory", resource: "*", effect: "deny" },
    { action: "external_directory", resource: `${worktreeGlob}/**`, effect: "allow" },
    { action: "doom_loop", resource: "*", effect: "deny" },
    ...CREDENTIAL_READ_DENIES.flatMap(withRelativeForm).map(
      (resource): OpenCodeV2PermissionRule => ({ action: "read", resource, effect: "deny" }),
    ),
    ...CREDENTIAL_READ_ALLOWS.flatMap(withRelativeForm).map(
      (resource): OpenCodeV2PermissionRule => ({ action: "read", resource, effect: "allow" }),
    ),
    ...fileScopeRules("edit", worktreeGlob, stripped),
    ...fileScopeRules("write", worktreeGlob, stripped),
  ];
}

/**
 * Fail-closed checks on the generated scope: edits and writes outside this worktree are denied, edits inside it are
 * not, and reads of key or credential files are denied.
 */
function assertWorktreeScope(document: OpenCodeConfigDocument, worktreePath: string, stripped: boolean): void {
  const worktreeGlob = worktreeGlobOf(worktreePath);
  const parent = worktreeGlob.slice(0, worktreeGlob.lastIndexOf("/"));
  const outside = [`${parent}/sibling-worktree/escape.txt`, "../escape.txt", "src/../../escape.txt", "/etc/passwd"];
  for (const action of ["edit", "write"] as const) {
    for (const resource of outside) {
      if (evaluatePermission(document.permissions, action, resource) !== "deny") {
        throw new OpenCodeAdapterError("permission_invariant", `${action} outside the worktree is not denied (${resource})`);
      }
    }
    if (!stripped && evaluatePermission(document.permissions, action, `${worktreeGlob}/src/index.ts`) === "deny") {
      throw new OpenCodeAdapterError("permission_invariant", `${action} inside the worktree is denied`);
    }
  }
  const home = os.homedir().replaceAll("\\", "/");
  for (const resource of [`${home}/.ssh/id_rsa`, `${worktreeGlob}/.env`]) {
    if (evaluatePermission(document.permissions, "read", resource) !== "deny") {
      throw new OpenCodeAdapterError("permission_invariant", `read of a credential path is not denied (${resource})`);
    }
  }
}

export class OpenCodeConfigGenerator {
  generate(input: GenerateConfigInput): GeneratedOpenCodeConfig {
    assertOutsidePersonalConfig(input.configDir);
    assertOutsideWorktree(input.configDir, input.worktreePath);
    const preserve = readPreserve(input.preservePaths ?? []);
    const baseUrl = assertLoopbackUrl(input.connection.baseUrl, "provider baseURL");
    const mcpUrl = assertLoopbackUrl(input.mcp.url, "leased MCP url");
    if (input.mcp.bearerToken.trim().length === 0) {
      throw new OpenCodeAdapterError("mcp_invariant", "leased MCP bearer token is empty");
    }
    // Wrapped agents run builds and tests, so bash is on and the shell rule table decides each command.
    // Stripped mode keeps bash off as well as denying every edit.
    const tools: OpenCodeTools =
      input.mode === "stripped"
        ? { bash: false, webfetch: false, websearch: false, edit: false, write: false }
        : { bash: true, webfetch: false, websearch: false };
    const ephemeral: OpenCodeConfigDocument = {
      $schema: "https://opencode.ai/config.json",
      plugins: [],
      compaction: { auto: false },
      tools,
      // OpenCode reads native rules from `permissions`; the singular `permission` array is dropped by the fork normalizer.
      permissions: permissionRulesFor(input.worktreePath, input.mode === "stripped", input.packageInstallAllowed === true),
      mcp: {
        "ef-harness": {
          type: "remote",
          url: mcpUrl,
          enabled: true,
          headers: { Authorization: `Bearer ${input.mcp.bearerToken}` },
        },
      },
      model: `${input.connection.provider}/${input.connection.model}`,
      provider: {
        [input.connection.provider]:
          input.connection.provider === "openai-compatible"
            ? {
                // The key is read from the child environment (providerEnv), never written into the file.
                npm: "@ai-sdk/openai-compatible",
                options: { baseURL: baseUrl, apiKey: `{env:${OPENAI_COMPATIBLE_KEY_ENV}}` },
                models: { [input.connection.model]: {} },
              }
            : { settings: { baseURL: baseUrl } },
      },
    };
    const document = resolveEffectiveOpenCodeConfig({
      ephemeral,
      repoConfig: input.repoConfig ?? null,
      userConfig: input.userConfig ?? null,
    });
    assertInvariants(document);
    assertWorktreeScope(document, input.worktreePath, input.mode === "stripped");
    const serialized = JSON.stringify(document);
    if (input.connection.apiKey && serialized.includes(input.connection.apiKey)) {
      throw new OpenCodeAdapterError("provider_route", "provider key must not be written into opencode.json");
    }
    fs.mkdirSync(input.configDir, { recursive: true });
    const configPath = path.join(path.resolve(input.configDir), "opencode.json");
    fs.writeFileSync(configPath, `${JSON.stringify(document, null, 2)}\n`, "utf8");
    assertPreserve(preserve);
    const routed = providerEnv(input.connection);
    return {
      configDir: path.resolve(input.configDir),
      configPath,
      document,
      env: routed,
      providerEnv: routed,
    };
  }
}
