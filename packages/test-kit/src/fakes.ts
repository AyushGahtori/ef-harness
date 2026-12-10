// Doubles for the seams that touch models, tiers, ACLs and the OpenCode runtime. Each fake answers the same calls the
// real object answers, in memory, so a fast test exercises our logic without a process, a model or the OS.
import fs from "node:fs";
import path from "node:path";
import type { AttemptAclState, AttemptFolderAclPort } from "@ef-harness/sandbox";
import { tempDir } from "./temp.js";
import type { core } from "@ef-harness/runtime-adapters";
import type { GatewayRole, GatewayTurnInput, GatewayTurnResult, ModelGateway } from "../../../apps/daemon/src/models/model-gateway.js";

type AgentRuntimeAdapter = core.AgentRuntimeAdapter;
type ForeignRuntimeId = core.ForeignRuntimeId;
type PermissionReply = core.PermissionReply;
type NormalizedUsage = core.NormalizedUsage;
type ProbeResult = core.ProbeResult;
type SessionHandle = core.SessionHandle;
type SessionStartSpec = core.SessionStartSpec;
type TurnReceipt = core.TurnReceipt;
type InterruptResult = core.InterruptResult;
type ResumeResult = core.ResumeResult;
type AuthStatus = core.AuthStatus;

// ---------------------------------------------------------------------------------------------------------------------
// Model gateway
// ---------------------------------------------------------------------------------------------------------------------

/** One scripted reply. `when` matches the prompt text (a substring, or a regular expression). First match wins. */
export interface GatewayReply {
  readonly when?: string | RegExp;
  readonly text: string;
}

export type GatewayScript = readonly GatewayReply[] | ((role: GatewayRole, input: GatewayTurnInput) => string);

export interface FakeGatewayCall {
  readonly role: GatewayRole;
  readonly input: GatewayTurnInput;
}

/** A gateway double: scripted replies, every call recorded in `calls`. */
export type FakeGateway = ModelGateway & { readonly calls: FakeGatewayCall[] };

function promptText(input: GatewayTurnInput): string {
  return JSON.stringify(input);
}

function replyFor(script: GatewayScript, role: GatewayRole, input: GatewayTurnInput): string {
  if (typeof script === "function") return script(role, input);
  const text = promptText(input);
  for (const reply of script) {
    if (reply.when === undefined) return reply.text;
    if (typeof reply.when === "string" ? text.includes(reply.when) : reply.when.test(text)) return reply.text;
  }
  throw new Error(`fakeGateway: no scripted reply matches the ${role} prompt`);
}

/**
 * A model gateway that never reaches a provider. `completeRoleTurn` answers from `script` and records the call.
 * Budget and routing reads report "no provider configured, nothing spent".
 */
export function fakeGateway(script: GatewayScript = []): FakeGateway {
  const calls: FakeGatewayCall[] = [];
  const gateway = {
    calls,
    async completeRoleTurn(role: GatewayRole, input: GatewayTurnInput): Promise<GatewayTurnResult> {
      calls.push({ role, input });
      const text = replyFor(script, role, input);
      return {
        role,
        provider: "fake",
        model: "fake-model",
        text,
        usage: { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, reasoningTokens: 0 },
        costMicroUsd: 0,
      } as unknown as GatewayTurnResult;
    },
    routingSummary: () => ({
      activeProvider: null,
      configured: false,
      roles: {},
      spentMicroUsd: 0,
      reservedMicroUsd: 0,
      capMicroUsd: 0,
    }),
    spentMicroUsd: () => 0,
    remainingBudgetMicroUsd: () => Number.MAX_SAFE_INTEGER,
    setBudgetCapMicroUsd: () => undefined,
    setPressureLevel: () => undefined,
    abortAllInFlight: () => undefined,
    cacheDiagnostics: () => undefined,
  };
  return gateway as unknown as FakeGateway;
}

// ---------------------------------------------------------------------------------------------------------------------
// Sandbox tier probe
// ---------------------------------------------------------------------------------------------------------------------

/**
 * The startup tier probe the daemon takes. `"worktree"` (the default) reports no hardening tier available, so the
 * isolation is the worktree alone. A letter A-D reports that one tier as available. Nothing is probed on the host.
 */
export function fakeProbe(tier: "worktree" | "A" | "B" | "C" | "D" = "worktree") {
  return async (): Promise<Partial<Record<"A" | "B" | "C" | "D", { available: boolean; reason?: string }>>> => {
    if (tier === "worktree") return {};
    return { [tier]: { available: true, reason: "fake probe" } };
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// ACL port
// ---------------------------------------------------------------------------------------------------------------------

export interface FakeAclPort extends AttemptFolderAclPort {
  /** Targets currently protected by a fake grant, with the capability SID they were protected for. */
  readonly protectedTargets: ReadonlyMap<string, { readonly capabilitySid: string; readonly isDirectory: boolean }>;
}

const NO_ACL_STATE: Omit<AttemptAclState, "exists"> = {
  reparse: false,
  allowModify: false,
  denyWrite: false,
  userDeny: false,
  userDenyDelete: false,
  userDenyDeleteChild: false,
  label: "",
  acl: "",
};

/**
 * The attempt-folder ACL port with the Windows calls removed. It keeps the grants in memory with the same shape the
 * real Tier C port reports back, so verify logic can be exercised without `icacls` or the broker.
 */
export function fakeAclPort(options: { readonly enforced?: boolean } = {}): FakeAclPort {
  const grants = new Map<string, { capabilitySid: string; isDirectory: boolean }>();
  let sidCounter = 0;
  const stateOf = (target: string): AttemptAclState => {
    const grant = grants.get(target);
    if (!grant) return { ...NO_ACL_STATE, exists: fs.existsSync(target) };
    return {
      exists: true,
      reparse: false,
      allowModify: true,
      denyWrite: true,
      userDeny: true,
      userDenyDelete: true,
      userDenyDeleteChild: grant.isDirectory,
      label: "S:AI(ML;OICI;NW;;;LW)",
      acl: `fake:${grant.capabilitySid}`,
    };
  };
  const protect = (target: string, capabilitySid: string, isDirectory: boolean) => {
    grants.set(target, { capabilitySid, isDirectory });
  };
  return {
    enforced: options.enforced ?? true,
    get protectedTargets() {
      return grants;
    },
    newCapabilitySid: () => `S-1-15-3-fake-${++sidCounter}`,
    async prepareEmpty(input) {
      protect(input.worktree, input.capabilitySid, true);
      protect(input.temp, input.capabilitySid, true);
    },
    async protect(target, capabilitySid, isDirectory) {
      protect(target, capabilitySid, isDirectory);
    },
    async protectPool(target) {
      protect(target, "pool", true);
    },
    async verify(target) {
      return stateOf(target);
    },
    async verifyAll(items) {
      return items.map((item) => stateOf(item.target));
    },
    releaseSync(targets) {
      for (const target of targets) grants.delete(target.target);
    },
    async tree() {
      return { applied: 0, skippedReparse: 0 };
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// OpenCode runtime
// ---------------------------------------------------------------------------------------------------------------------

export interface FakeRuntime extends AgentRuntimeAdapter {
  /** Every adapter method called, in order, with its session id when it has one. */
  readonly calls: { readonly method: string; readonly sessionId?: string }[];
}

/**
 * An OpenCode runtime double answering the ten `AgentRuntimeAdapter` methods the live adapter suite checks
 * (scripts/opencode-fork/conformance/runtime-adapter-suite.mjs). Sessions live in memory. A turn on a session that was
 * never started, or was terminated, throws, the same as the real adapter does.
 */
export function fakeRuntime(options: { readonly runtime?: ForeignRuntimeId } = {}): FakeRuntime {
  const sessions = new Map<string, { turns: number }>();
  const calls: { method: string; sessionId?: string }[] = [];
  const record = (method: string, sessionId?: string) => {
    calls.push(sessionId === undefined ? { method } : { method, sessionId });
  };
  const requireSession = (sessionId: string): { turns: number } => {
    const session = sessions.get(sessionId);
    if (!session) throw new Error(`fakeRuntime: no session ${sessionId}`);
    return session;
  };
  const usageZero: NormalizedUsage = {
    inputTokens: 0,
    cachedInputTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
  };
  return {
    runtime: options.runtime ?? "opencode",
    calls,
    async probe(): Promise<ProbeResult> {
      record("probe");
      return {
        runtime: options.runtime ?? "opencode",
        installed: true,
        version: "0.0.0-fake",
        status: "ready",
        compliant: true,
        complianceReason: "fake runtime",
        minVersion: null,
        gateReason: "ok",
        modes: ["wrapped"],
        launchCodingTasks: true,
      };
    },
    async authStatus(): Promise<AuthStatus> {
      record("authStatus");
      return { signedIn: true, expiresAt: null, quota: null, source: "injected" };
    },
    async startSession(spec: SessionStartSpec): Promise<SessionHandle> {
      record("startSession", spec.sessionId);
      sessions.set(spec.sessionId, { turns: 0 });
      return {
        sessionId: spec.sessionId,
        runtime: options.runtime ?? "opencode",
        mode: "wrapped",
        modeReason: "fake runtime",
        jobId: `job-${spec.sessionId}`,
        sandboxTier: "A",
        proxyEndpoint: "",
        mcpLeaseId: "",
        mcpEndpoint: "",
        mcpTools: [],
        pid: 0,
        nativeFileTools: false,
        nativeShell: false,
        nativeWeb: false,
        environment: {},
      };
    },
    async sendTurn(sessionId: string, briefOrPrompt: string): Promise<TurnReceipt> {
      record("sendTurn", sessionId);
      const session = requireSession(sessionId);
      session.turns += 1;
      return { sessionId, turnId: `${sessionId}-turn-${session.turns}`, deliveredPrompt: briefOrPrompt };
    },
    async interrupt(sessionId: string): Promise<InterruptResult> {
      record("interrupt", sessionId);
      requireSession(sessionId);
      return { sessionId, denied: [], killedPids: [], elapsedMs: 0 };
    },
    async resume(sessionId: string, checkpointRef: string): Promise<ResumeResult> {
      record("resume", sessionId);
      if (!sessions.has(sessionId)) sessions.set(sessionId, { turns: 0 });
      return { supported: true, reason: "resumed", sessionId, checkpointRef };
    },
    async respondPermission(sessionId: string, _requestId: string, decision: PermissionReply): Promise<PermissionReply> {
      record("respondPermission", sessionId);
      requireSession(sessionId);
      return decision;
    },
    async usage(sessionId: string) {
      record("usage", sessionId);
      requireSession(sessionId);
      return { ...usageZero };
    },
    async terminate(sessionId: string): Promise<InterruptResult> {
      record("terminate", sessionId);
      requireSession(sessionId);
      sessions.delete(sessionId);
      return { sessionId, denied: [], killedPids: [], elapsedMs: 0 };
    },
    async dispose(): Promise<void> {
      record("dispose");
      sessions.clear();
    },
  };
}

/**
 * A project folder for a fast test: a `.git` marker (so project.create does not run `git init`) and a README. It is not a
 * repository. Code that runs git (readPorcelain in apps/daemon/src/execution/build-coordinator-support.ts, git-engine's
 * exec-git) needs a real checkout from gitRepo(), which belongs in a system test.
 */
export function fakeProject(name = "project"): string {
  const dir = tempDir(`project-${name}`);
  fs.mkdirSync(path.join(dir, ".git"), { recursive: true });
  fs.writeFileSync(path.join(dir, "README.md"), `# ${name}\n`);
  return dir;
}
