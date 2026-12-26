import { HEARTBEAT_KEYS, sameViewExcept } from "../shell/view-state.js";
import { confirmedChange } from "./confirmed-change.js";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DaemonView } from "../shell/types.js";

export type ReasoningEffortLevel = "off" | "low" | "medium" | "high" | "max";

interface SavedConnectionRow {
  readonly id: string;
  readonly provider: string;
  readonly label: string | null;
  readonly enabled: boolean;
  readonly createdAt: number;
  readonly expiresAt: number | null;
  readonly authKind: string;
}

interface CliInstallGuide {
  readonly windows: string;
  readonly macos: string;
  readonly linux: string;
  readonly steps: readonly string[];
  readonly docsUrl: string;
}

interface CliProbeSnapshot {
  readonly id: string;
  readonly displayName: string;
  readonly provider: string;
  readonly billingKind: "plan_allowance" | "api_key";
  readonly billingLabel: string;
  readonly authMode: string;
  readonly requiresOptIn: boolean;
  readonly optedIn: boolean;
  readonly policyNotice: string | null;
  readonly installed: boolean;
  readonly resolvedBinary: string | null;
  readonly version: string | null;
  readonly buildNote?: string;
  readonly signedIn: boolean;
  readonly authDetail: string;
  readonly status: "ready" | "needs_login" | "missing" | "opt_in_required" | "checking" | "check_failed";
  readonly probedAt?: number;
  readonly defaultModel: string;
  readonly models: readonly string[];
  readonly supportedEfforts: readonly ReasoningEffortLevel[];
  readonly defaultMaxConcurrency: number;
  readonly install: CliInstallGuide;
  readonly loginCommandText: string;
  readonly loginNote: string;
}

interface ApiProviderSpec {
  readonly id: string;
  readonly displayName: string;
  readonly billingKind: string;
  readonly billingLabel: string;
  readonly keyPrefixHint: string;
  readonly defaultModel: string;
  readonly models: readonly string[];
  readonly supportedEfforts: readonly ReasoningEffortLevel[];
  readonly consoleUrl: string;
}

interface LocalRuntimeSnapshot {
  readonly id: "ollama" | "lmstudio";
  readonly displayName: string;
  readonly baseUrl: string;
  readonly reachable: boolean;
  readonly models: readonly string[];
}

interface RouteTarget {
  readonly kind: "api" | "oauth" | "cli" | "local";
  readonly id: string;
  readonly model: string;
  readonly effort: ReasoningEffortLevel;
}

interface ConnectionDefaultSettings {
  readonly model: string;
  readonly effort: ReasoningEffortLevel;
  readonly maxConcurrency?: number;
}

interface RoutingState {
  readonly activeBackend: RouteTarget | null;
  readonly roleRoutes: Readonly<Record<string, RouteTarget>>;
  readonly connectionDefaults: Readonly<Record<string, ConnectionDefaultSettings>>;
  readonly allowPaidFallback: boolean;
}

interface OAuthFlowState {
  readonly flowId: string;
  readonly provider: "siwc" | "openrouter" | "copilot";
  readonly status: "pending" | "completed" | "failed" | "cancelled";
  readonly authUrl: string;
  readonly userCode?: string;
  readonly message: string;
}

export interface CliRunLogEntry {
  readonly runId: string;
  readonly cliId: string;
  readonly stage: string;
  readonly role: string;
  readonly model: string;
  readonly effort: string;
  readonly commandDisplay: string;
  readonly startedAt: number;
  readonly finishedAt: number | null;
  readonly elapsedMs: number;
  readonly status: "running" | "completed" | "failed";
  readonly exitCode: number | null;
  readonly failureClass: string | null;
  readonly failureHint: string | null;
  readonly outputLines: readonly string[];
  readonly totalBytes: number;
}

interface CatalogPayload {
  readonly saved: readonly SavedConnectionRow[];
  readonly clis: readonly CliProbeSnapshot[];
  readonly localModels: readonly LocalRuntimeSnapshot[];
  readonly apiProviders: readonly ApiProviderSpec[];
  readonly routing: RoutingState;
  readonly oauthFlows: readonly OAuthFlowState[];
  readonly cliLogs: readonly CliRunLogEntry[];
  readonly geminiOptIn: boolean;
  readonly platform: string;
  /** Tool checks still running behind this answer. */
  readonly checking?: readonly string[];
}

export interface ConnectionsPanelProps {
  readonly view: DaemonView;
  readonly callRpc: (method: string, params?: Record<string, unknown>) => Promise<unknown>;
  readonly cliLogsLive: readonly CliRunLogEntry[];
  /** What a test draws the screen with; the panel reads its own otherwise. */
  readonly initialCatalog?: unknown;
  readonly initialKeyProvider?: string;
}

const EF_ROLES: readonly { readonly id: string; readonly label: string; readonly hint: string }[] = [
  { id: "discoveryPrimary", label: "Discovery", hint: "Questions & spec capture" },
  { id: "discoveryStrongerReviewer", label: "Spec Reviewer", hint: "Validates discovery answers" },
  { id: "architect", label: "System Architect", hint: "Architecture pack & diagrams" },
  { id: "planner", label: "Master Planner", hint: "Master plan decomposition" },
  { id: "featurePlanner", label: "Feature Planner", hint: "Splits features into tasks" },
  { id: "taskAuthor", label: "Task Author", hint: "Writes task briefs & checks" },
  { id: "narrativeWriter", label: "Narrative Writer", hint: "Plan summaries & docs" },
  { id: "worker", label: "Coding Workers", hint: "Implements code in worktrees" },
];

const EFFORT_OPTIONS: readonly ReasoningEffortLevel[] = ["off", "low", "medium", "high", "max"];

function detectProviderFromPrefix(rawKey: string): string | null {
  const k = rawKey.trim();
  if (k.startsWith("sk-ant-")) return "anthropic";
  if (k.startsWith("sk-or-v1-")) return "openrouter";
  if (k.startsWith("AIza")) return "gemini";
  if (k.startsWith("sk-proj-")) return "openai";
  return null;
}

function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0s";
  if (ms < 1000) return `${String(Math.round(ms))}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

export const ConnectionsPanel = memo(function ConnectionsPanel({
  view,
  callRpc,
  cliLogsLive,
  initialCatalog,
  initialKeyProvider,
}: ConnectionsPanelProps) {
  const [subTab, setSubTab] = useState<"subs" | "keys" | "routing" | "console">("subs");
  const [catalog, setCatalog] = useState<CatalogPayload | null>((initialCatalog as CatalogPayload | undefined) ?? null);
  const [loading, setLoading] = useState(initialCatalog === undefined);
  const [probing, setProbing] = useState(false);
  const [notice, setNotice] = useState<{ kind: "ok" | "error" | "info"; text: string } | null>(null);
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);
  const [expandedCli, setExpandedCli] = useState<string | null>("cursor");
  const [testingCli, setTestingCli] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, { ok: boolean; text: string; hint?: string }>>({});
  const [customModels, setCustomModels] = useState<Record<string, string>>({});

  // API key form state
  const [keyProvider, setKeyProvider] = useState(initialKeyProvider ?? "deepseek");
  /** Only another service has an address of its own. */
  const [keyAddress, setKeyAddress] = useState("");
  const [keyLabel, setKeyLabel] = useState("");
  const [rawKey, setRawKey] = useState("");
  const [savingKey, setSavingKey] = useState(false);

  // Selected terminal run in CLI Console
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);

  const projectId = view.projectInfo?.projectId ?? view.project.id ?? "m1";
  const callRpcRef = useRef(callRpc);
  callRpcRef.current = callRpc;
  const catalogLoadingRef = useRef(false);
  const hasLoadedCatalogRef = useRef(false);

  const loadCatalog = useCallback(async (silent = false, refresh = true) => {
    if (catalogLoadingRef.current) return;
    catalogLoadingRef.current = true;
    if (!silent && !hasLoadedCatalogRef.current) setLoading(true);
    try {
      const res = (await callRpcRef.current("connections.catalog", { quick: true, refresh })) as CatalogPayload | null;
      if (res && typeof res === "object" && Array.isArray(res.clis)) {
        hasLoadedCatalogRef.current = true;
        setCatalog(res);
      } else {
        setNotice({
          kind: "error",
          text: "Connections backend returned an unexpected response. Try clicking Refresh Probes.",
        });
      }
    } catch (err) {
      setNotice({
        kind: "error",
        text: `Could not load connections catalog: ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      catalogLoadingRef.current = false;
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadCatalog(false);
  }, [loadCatalog]);

  // Changed somewhere else (another window, or OpenCode): read again without blanking the page.
  useEffect(() => {
    if (view.connectionsRev) void loadCatalog(true, false);
  }, [view.connectionsRev, loadCatalog]);

  // Tool checks end one by one behind the first answer; read again until none is left.
  const stillChecking = catalog?.checking?.length ?? 0;
  useEffect(() => {
    if (stillChecking === 0) return undefined;
    const id = window.setTimeout(() => void loadCatalog(true, false), 700);
    return () => window.clearTimeout(id);
  }, [catalog, stillChecking, loadCatalog]);

  // Poll lightweight OAuth status until pending flows finish (detects per-flow completion even if another flow is still pending)
  const hasPendingOAuth = Boolean(catalog?.oauthFlows.some((f) => f.status === "pending"));
  const seenFinishedFlowsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!hasPendingOAuth) return undefined;
    const id = window.setInterval(() => {
      void (async () => {
        try {
          const res = (await callRpcRef.current("connections.oauthStatus", {})) as {
            flows?: readonly OAuthFlowState[];
          } | null;
          if (!res || !Array.isArray(res.flows)) return;
          const nextFlows = res.flows;
          setCatalog((prev) => (prev ? { ...prev, oauthFlows: nextFlows } : prev));
          const newlyDone = nextFlows.filter(
            (f) => (f.status === "completed" || f.status === "failed") && !seenFinishedFlowsRef.current.has(f.flowId),
          );
          if (newlyDone.length > 0) {
            for (const f of newlyDone) seenFinishedFlowsRef.current.add(f.flowId);
            const latest = newlyDone[newlyDone.length - 1]!;
            setNotice({ kind: latest.status === "completed" ? "ok" : "error", text: latest.message });
            void loadCatalog(true);
          }
        } catch {
          // Transient poll error; keep polling until flow completes or times out.
        }
      })();
    }, 1_800);
    return () => window.clearInterval(id);
  }, [hasPendingOAuth, loadCatalog]);

  const mergedLogs = useMemo(() => {
    const byId = new Map<string, CliRunLogEntry>();
    for (const row of catalog?.cliLogs ?? []) byId.set(row.runId, row);
    for (const row of cliLogsLive) byId.set(row.runId, row);
    return [...byId.values()].sort((a, b) => b.startedAt - a.startedAt);
  }, [catalog?.cliLogs, cliLogsLive]);

  const selectedLog = useMemo(() => {
    if (mergedLogs.length === 0) return null;
    if (selectedRunId) {
      const hit = mergedLogs.find((r) => r.runId === selectedRunId);
      if (hit) return hit;
    }
    return mergedLogs[0] ?? null;
  }, [mergedLogs, selectedRunId]);

  const routing: RoutingState = catalog?.routing ?? {
    activeBackend: null,
    roleRoutes: {},
    connectionDefaults: {},
    allowPaidFallback: false,
  };

  // All selectable backends for 1-click toggle & role routing
  const nativeCopilotConnected = Boolean(catalog?.saved.some((c) => c.enabled && c.provider === "copilot"));
  const nativeOpenAiConnected = Boolean(
    catalog?.saved.some((c) => c.enabled && c.authKind === "sign_in_with_chatgpt"),
  );

  const allTargets = useMemo(() => {
    const items: Array<{
      readonly key: string;
      readonly kind: RouteTarget["kind"];
      readonly id: string;
      readonly label: string;
      readonly billingLabel: string;
      readonly ready: boolean;
      readonly defaultModel: string;
      readonly models: readonly string[];
      readonly efforts: readonly ReasoningEffortLevel[];
    }> = [];

    for (const conn of catalog?.saved ?? []) {
      if (!conn.enabled) continue;
      const spec = catalog?.apiProviders.find((p) => p.id === conn.provider);
      const isOAuth = conn.authKind === "sign_in_with_chatgpt" || conn.authKind === "github_device_flow";
      const kind: RouteTarget["kind"] = isOAuth ? "oauth" : "api";
      const key = `${kind}:${conn.provider}`;
      if (items.some((i) => i.key === key)) continue;
      const savedDef = routing.connectionDefaults[key];
      items.push({
        key,
        kind,
        id: conn.provider,
        label: conn.label || spec?.displayName || conn.provider,
        billingLabel: isOAuth ? "Plan Allowance" : (spec?.billingLabel ?? "Pay per Token"),
        ready: true,
        defaultModel: savedDef?.model || spec?.defaultModel || "gpt-4o",
        models: spec?.models ?? ["gpt-4o"],
        efforts: spec?.supportedEfforts ?? EFFORT_OPTIONS,
      });
    }

    for (const cli of catalog?.clis ?? []) {
      // If the user already connected GitHub Copilot natively via OAuth and doesn't have the CLI installed,
      // don't clutter the top switcher with a redundant disabled CLI chip.
      if (cli.id === "copilot" && nativeCopilotConnected && cli.status !== "ready") continue;
      if (cli.id === "codex" && nativeOpenAiConnected && cli.status !== "ready") continue;
      const savedDef = routing.connectionDefaults[`cli:${cli.id}`];
      items.push({
        key: `cli:${cli.id}`,
        kind: "cli",
        id: cli.id,
        label: cli.displayName,
        billingLabel: cli.billingLabel,
        ready: cli.status === "ready",
        defaultModel: savedDef?.model || cli.defaultModel,
        models: cli.models,
        efforts: cli.supportedEfforts,
      });
    }

    for (const loc of catalog?.localModels ?? []) {
      if (!loc.reachable || loc.models.length === 0) continue;
      const key = `local:${loc.id}`;
      const savedDef = routing.connectionDefaults[key];
      items.push({
        key,
        kind: "local",
        id: loc.id,
        label: loc.displayName,
        billingLabel: "Local GPU/CPU (Free)",
        ready: true,
        defaultModel: savedDef?.model || loc.models[0] || "llama3",
        models: loc.models,
        efforts: ["off", "low", "high"],
      });
    }

    // Put ready/connected backends first so active subscriptions & APIs are always front-and-center.
    return items.sort((a, b) => Number(b.ready) - Number(a.ready));
  }, [catalog, routing.connectionDefaults, nativeCopilotConnected, nativeOpenAiConnected]);

  const handleRefreshProbes = async () => {
    setProbing(true);
    setNotice({ kind: "info", text: "Refreshing Windows PATH registry & probing installed CLIs…" });
    try {
      await callRpc("connections.cliProbe", {});
      await loadCatalog(true);
      setNotice({ kind: "ok", text: "Refreshed all CLI probes & local model endpoints." });
    } catch (err) {
      setNotice({ kind: "error", text: err instanceof Error ? err.message : String(err) });
    } finally {
      setProbing(false);
    }
  };

  const handleSetActiveBackend = async (target: RouteTarget) => {
    try {
      const res = (await callRpc("connections.setRouting", {
        activeBackend: target,
        connectionDefaults: {
          [`${target.kind}:${target.id}`]: {
            model: target.model,
            effort: target.effort,
          },
        },
      })) as { routing?: RoutingState } | null;
      if (res?.routing) {
        setCatalog((prev) => (prev ? { ...prev, routing: res.routing! } : prev));
      } else {
        await loadCatalog(true);
      }
      setNotice({
        kind: "ok",
        text: `Switched active backend to ${target.id} (${target.model} · thinking: ${target.effort}). Applies immediately on the next turn.`,
      });
    } catch (err) {
      setNotice({ kind: "error", text: err instanceof Error ? err.message : String(err) });
    }
  };

  const handleUpdateConnectionDefaults = async (
    key: string,
    next: ConnectionDefaultSettings,
    alsoUpdateActive: boolean,
    kind: RouteTarget["kind"],
    id: string,
  ) => {
    try {
      const patch: Record<string, unknown> = {
        connectionDefaults: { [key]: next },
      };
      if (alsoUpdateActive) {
        patch.activeBackend = { kind, id, model: next.model, effort: next.effort };
      }
      const res = (await callRpc("connections.setRouting", patch)) as { routing?: RoutingState } | null;
      if (res?.routing) {
        setCatalog((prev) => (prev ? { ...prev, routing: res.routing! } : prev));
      } else {
        await loadCatalog(true);
      }
    } catch (err) {
      setNotice({ kind: "error", text: err instanceof Error ? err.message : String(err) });
    }
  };

  const handleUpdateRoleRoute = async (roleId: string, route: RouteTarget | null) => {
    try {
      const res = (await callRpc("connections.setRouting", { roleRoutes: { [roleId]: route } })) as {
        routing?: RoutingState;
      } | null;
      if (res?.routing) {
        setCatalog((prev) => (prev ? { ...prev, routing: res.routing! } : prev));
      } else {
        await loadCatalog(true);
      }
    } catch (err) {
      setNotice({ kind: "error", text: err instanceof Error ? err.message : String(err) });
    }
  };

  const handleStartOAuth = async (provider: "siwc" | "openrouter" | "copilot") => {
    setNotice({ kind: "info", text: `Opening browser sign-in for ${provider.toUpperCase()}…` });
    try {
      const flow = (await callRpc("connections.oauthStart", { provider, projectId })) as OAuthFlowState;
      if (flow && typeof flow === "object" && typeof flow.flowId === "string") {
        setCatalog((prev) =>
          prev
            ? { ...prev, oauthFlows: [...prev.oauthFlows.filter((f) => f.provider !== flow.provider), flow] }
            : prev,
        );
      }
      if (flow?.message) {
        setNotice({ kind: flow.status === "failed" ? "error" : "info", text: flow.message });
      }
    } catch (err) {
      setNotice({ kind: "error", text: err instanceof Error ? err.message : String(err) });
    }
  };

  const handleCancelOAuth = async (flowId: string) => {
    try {
      await callRpc("connections.oauthCancel", { flowId });
    } catch (err) {
      setNotice({ kind: "error", text: `The sign-in was not cancelled: ${err instanceof Error ? err.message : String(err)}` });
      return;
    }
    setCatalog((prev) =>
      prev
        ? { ...prev, oauthFlows: prev.oauthFlows.filter((f) => f.flowId !== flowId) }
        : prev,
    );
    setNotice({ kind: "info", text: "Browser sign-in cancelled." });
  };

  const handleLaunchInstall = async (cliId: string) => {
    try {
      const res = (await callRpc("connections.cliLaunchInstall", { cliId })) as { launched?: boolean; commandText?: string; error?: string };
      if (res?.launched) {
        setNotice({
          kind: "ok",
          text: `Opened installer terminal (${res.commandText ?? cliId}). When it finishes, click Refresh Probes.`,
        });
      } else {
        setNotice({ kind: "error", text: res?.error || "Could not launch terminal; copy the command manually." });
      }
    } catch (err) {
      setNotice({ kind: "error", text: err instanceof Error ? err.message : String(err) });
    }
  };

  const handleLaunchLogin = async (cliId: string) => {
    try {
      const res = (await callRpc("connections.cliLaunchLogin", { cliId })) as { launched?: boolean; commandText?: string; error?: string };
      if (res?.launched) {
        setNotice({
          kind: "ok",
          text: `Opened login terminal running '${res.commandText ?? cliId}'. Finish sign-in in your browser, close the terminal, then click Verify & Test.`,
        });
      } else {
        setNotice({ kind: "error", text: res?.error || "Could not open login terminal." });
      }
    } catch (err) {
      setNotice({ kind: "error", text: err instanceof Error ? err.message : String(err) });
    }
  };

  const handleTestCli = async (cli: CliProbeSnapshot) => {
    const def = routing.connectionDefaults[`cli:${cli.id}`];
    const model = customModels[`cli:${cli.id}`]?.trim() || def?.model || cli.defaultModel;
    const effort = def?.effort || "low";
    setTestingCli(cli.id);
    setNotice({ kind: "info", text: `Running 1-line JSON smoke turn on ${cli.displayName} (${model})…` });
    try {
      const res = (await callRpc("connections.cliTestTurn", {
        cliId: cli.id,
        model,
        effort,
      })) as { ok?: boolean; elapsedMs?: number; text?: string; message?: string; hint?: string; runId?: string };
      if (res?.ok) {
        setTestResults((prev) => ({
          ...prev,
          [cli.id]: { ok: true, text: `Passed in ${formatDuration(res.elapsedMs ?? 0)} — ${res.text ?? "OK"}` },
        }));
        setNotice({ kind: "ok", text: `${cli.displayName} verified and ready! (${formatDuration(res.elapsedMs ?? 0)})` });
      } else {
        setTestResults((prev) => ({
          ...prev,
          [cli.id]: {
            ok: false,
            text: res?.message || "Smoke test failed",
            ...(res?.hint !== undefined ? { hint: res.hint } : {}),
          },
        }));
        setNotice({ kind: "error", text: res?.hint || res?.message || `${cli.displayName} test failed.` });
      }
      if (res?.runId) setSelectedRunId(res.runId);
      await loadCatalog(true);
    } catch (err) {
      setNotice({ kind: "error", text: err instanceof Error ? err.message : String(err) });
    } finally {
      setTestingCli(null);
    }
  };

  const handleTestNativeTarget = async (
    key: string,
    kind: "oauth" | "local",
    id: string,
    label: string,
    model: string,
    effort: ReasoningEffortLevel,
  ) => {
    setTestingCli(key);
    setNotice({ kind: "info", text: `Running 1-line JSON smoke turn on ${label} (${model})…` });
    try {
      const res = (await callRpc("connections.testTarget", {
        kind,
        id,
        model,
        effort,
      })) as { ok?: boolean; elapsedMs?: number; text?: string; model?: string; message?: string; hint?: string };
      if (res?.ok) {
        setTestResults((prev) => ({
          ...prev,
          [key]: { ok: true, text: `Passed in ${formatDuration(res.elapsedMs ?? 0)} (${res.model ?? model}) — ${res.text ?? "OK"}` },
        }));
        setNotice({ kind: "ok", text: `${label} verified and ready! (${formatDuration(res.elapsedMs ?? 0)})` });
      } else {
        setTestResults((prev) => ({
          ...prev,
          [key]: {
            ok: false,
            text: res?.message || "Smoke test failed",
            ...(res?.hint !== undefined ? { hint: res.hint } : {}),
          },
        }));
        setNotice({ kind: "error", text: res?.hint || res?.message || `${label} test failed.` });
      }
    } catch (err) {
      setNotice({ kind: "error", text: err instanceof Error ? err.message : String(err) });
    } finally {
      setTestingCli(null);
    }
  };

  const handleSaveApiKey = async () => {
    if (!rawKey.trim()) return;
    setSavingKey(true);
    try {
      const res = (await callRpc("connections.saveKey", {
        projectId,
        provider: keyProvider,
        label: keyLabel.trim() || `${catalog?.apiProviders.find((p) => p.id === keyProvider)?.displayName ?? keyProvider} key`,
        rawKey: rawKey.trim(),
        ...(keyProvider === "custom" && keyAddress.trim() ? { customBaseUrl: keyAddress.trim() } : {}),
      })) as { outcome?: string; message?: string };
      if (res?.outcome === "saved") {
        setRawKey("");
        setKeyLabel("");
        setNotice({ kind: "ok", text: "Your key is saved on this computer, locked by Windows. EF can use it now." });
        await loadCatalog(true);
      } else {
        setNotice({ kind: "error", text: res?.message || "Key could not be validated or saved." });
      }
    } catch (err) {
      setNotice({ kind: "error", text: err instanceof Error ? err.message : String(err) });
    } finally {
      setSavingKey(false);
    }
  };

  /** Reports success only when harnessd confirms the change; otherwise says so and shows what is really saved. */
  const applyChange = async (method: string, params: Record<string, unknown>, done: string): Promise<void> => {
    const outcome = await confirmedChange(callRpc, method, params);
    setNotice(outcome.ok ? { kind: "ok", text: done } : { kind: "error", text: `Not changed: ${outcome.reason}` });
    await loadCatalog(true);
  };

  const handleToggleSaved = (id: string, enabled: boolean) =>
    applyChange("connections.toggle", { id, enabled }, enabled ? "Connection enabled." : "Connection disabled.");

  const handleRemoveSaved = (id: string) => {
    setConfirmRemoveId(null);
    return applyChange("connections.remove", { id }, "Connection removed. Its saved key is deleted.");
  };

  const handleGeminiOptIn = (enabled: boolean) =>
    applyChange("connections.setGeminiOptIn", { enabled }, enabled ? "Gemini CLI allowed." : "Gemini CLI turned off.");

  const handlePaidFallback = async (allowPaidFallback: boolean) => {
    try {
      await callRpc("connections.setRouting", { allowPaidFallback });
      setNotice({ kind: "ok", text: allowPaidFallback ? "Paid fallback allowed." : "Paid fallback turned off." });
    } catch (err) {
      setNotice({ kind: "error", text: `Not changed: ${err instanceof Error ? err.message : String(err)}` });
    }
    await loadCatalog(true);
  };

  const copyText = (text: string, label: string) => {
    void navigator.clipboard?.writeText(text);
    setNotice({ kind: "info", text: `Copied ${label} to clipboard.` });
  };

  const activeKey = routing.activeBackend ? `${routing.activeBackend.kind}:${routing.activeBackend.id}` : null;
  const readyCount = allTargets.filter((t) => t.ready).length;
  const connected = allTargets.find((t) => t.ready)?.label ?? null;
  const chosenCompany = catalog?.apiProviders.find((p) => p.id === keyProvider) ?? null;
  const runningCliCount = mergedLogs.filter((r) => r.status === "running").length;

  return (
    <fieldset className="ef-dash-panel ef-plain-fieldset" data-panel="connections" disabled={view.link?.offline === true}>
      <div className="ef-card glow-cyan" data-connect-first="true" style={{ marginBottom: 14, padding: "14px 16px" }}>
        <h2 className="ef-section-title" style={{ fontSize: 17 }}>Connect your AI</h2>
        <p style={{ fontSize: 13, margin: "0 0 10px" }}>
          {connected
            ? `You are connected (${connected}). Nothing else is needed. You can add another key here.`
            : "EF needs an AI service to plan and build your app. The simplest way: make a key on the website of an AI company and paste it here. You pay that company for what you use."}
        </p>
        <div className="ef-conn-controls-grid">
          <label className="ef-conn-field">
            <span>AI company</span>
            <select className="ef-conn-input" value={keyProvider} onChange={(e) => setKeyProvider(e.target.value)}>
              {(catalog?.apiProviders ?? []).map((p) => (
                <option key={p.id} value={p.id}>{p.displayName}</option>
              ))}
            </select>
          </label>
          <label className="ef-conn-field">
            <span>Name for this key (you may leave it empty)</span>
            <input type="text" className="ef-conn-input" value={keyLabel} onChange={(e) => setKeyLabel(e.target.value)} />
          </label>
          {keyProvider === "custom" ? (
            <label className="ef-conn-field" style={{ gridColumn: "span 2" }}>
              <span>Address of the service (it is in that service's instructions and often ends in /v1)</span>
              <input type="text" className="ef-conn-input" data-field="key-address" placeholder="http://127.0.0.1:8080/v1" value={keyAddress} onChange={(e) => setKeyAddress(e.target.value)} />
            </label>
          ) : null}
          <label className="ef-conn-field" style={{ gridColumn: "span 2" }}>
            <span>Your key (it is stored on this computer, locked by Windows)</span>
            <div style={{ display: "flex", gap: 8 }}>
              <input
                type="password"
                className="ef-conn-input"
                style={{ flex: 1 }}
                placeholder="Paste the key here"
                value={rawKey}
                onChange={(e) => {
                  const val = e.target.value;
                  setRawKey(val);
                  const detected = detectProviderFromPrefix(val);
                  if (detected) setKeyProvider(detected);
                }}
              />
              <button type="button" className="ef-btn primary-cyan" disabled={savingKey || rawKey.trim().length < 6} onClick={() => void handleSaveApiKey()}>
                {savingKey ? "Checking…" : "Save key"}
              </button>
            </div>
          </label>
        </div>
        {chosenCompany?.consoleUrl ? (
          <p style={{ fontSize: 12, color: "var(--efd-text-muted)", margin: "8px 0 0" }}>No key yet? Make one at {chosenCompany.consoleUrl.replace(/^https:\/\//, "")}</p>
        ) : null}
      </div>

      {/* Inline Feedback Toast / Banner */}
      {notice ? (
        <div
          className={`ef-card ${notice.kind === "error" ? "glow-amber" : notice.kind === "ok" ? "glow-emerald" : "glow-cyan"}`}
          style={{ marginBottom: 12, padding: "9px 14px", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}
        >
          <span style={{ fontSize: 12.5, color: notice.kind === "error" ? "var(--efd-rose)" : notice.kind === "ok" ? "var(--efd-emerald)" : "var(--efd-cyan)" }}>
            {notice.text}
          </span>
          <button type="button" className="ef-btn" style={{ padding: "2px 8px", fontSize: 12 }} onClick={() => setNotice(null)}>
            Dismiss
          </button>
        </div>
      ) : null}

      {loading && !catalog ? (
        <div className="ef-card" style={{ padding: 24, textAlign: "center", color: "var(--efd-text-muted)" }}>
          Looking for your AI connections…
        </div>
      ) : !loading && !catalog ? (
        <div className="ef-card" style={{ padding: 24, textAlign: "center", color: "var(--efd-text-muted)", display: "flex", flexDirection: "column", alignItems: "center", gap: 12 }}>
          <div>EF could not read your connections.</div>
          <button type="button" className="ef-btn primary-cyan" onClick={() => void loadCatalog(false)}>
            Try again
          </button>
        </div>
      ) : null}

      <details className="ef-plan-details" data-other-ways="true">
        <summary>Other ways to connect</summary>
      {/* Top Active Switcher & Seamless Toggle Strip */}
      <div className="ef-card glow-cyan" style={{ marginBottom: 14, padding: "12px 16px" }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
          <div>
            <div className="ef-section-kicker" style={{ marginBottom: 3 }}>ACTIVE AI BACKEND · EXCLUSIVE 1-CLICK SWITCH</div>
            <div style={{ fontSize: 14, fontWeight: 700, color: "var(--efd-text)" }}>
              {routing.activeBackend
                ? `${routing.activeBackend.id.toUpperCase()} (${routing.activeBackend.kind}) · ${routing.activeBackend.model || "default"} · Thinking: ${routing.activeBackend.effort}`
                : catalog === null || (readyCount === 0 && stillChecking > 0)
                  ? "Checking your connections…"
                  : readyCount > 0
                  ? "Auto (using newest connected key) — click any subscription, CLI, or API chip below to lock exclusively"
                  : "No AI backend active yet — connect a Subscription, CLI, API Key, or Local model below"}
            </div>
            <div style={{ fontSize: 12, color: "var(--efd-text-muted)", marginTop: 2 }}>
              {routing.activeBackend
                ? routing.allowPaidFallback
                  ? "Using selected backend first (Paid Fallback is ON in Models & Thinking)."
                  : "Strict exclusive mode: ONLY this active backend is used across planning & coding — never falls back to another subscription or API key."
                : "Select a single subscription or API chip below so EF Harness routes exclusively through it."}
            </div>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <button
              type="button"
              className="ef-btn"
              disabled={probing}
              onClick={() => void handleRefreshProbes()}
            >
              {probing ? "Probing PATH…" : "↻ Refresh Probes"}
            </button>
            <button
              type="button"
              className={`ef-btn ${subTab === "console" ? "primary-cyan" : ""}`}
              onClick={() => setSubTab("console")}
            >
              {runningCliCount > 0 ? `● Live CLI Output (${runningCliCount})` : `CLI Terminal (${mergedLogs.length})`}
            </button>
          </div>
        </div>

        {/* Instant 1-Click Seamless Toggle Bar between Subscriptions, CLIs, APIs & Local */}
        {allTargets.length > 0 ? (
          <div className="ef-conn-switcher-row">
            {allTargets.map((item) => {
              const isSelected = activeKey === item.key;
              const def = routing.connectionDefaults[item.key];
              const model = def?.model || item.defaultModel;
              const effort = def?.effort || "high";
              return (
                <button
                  key={item.key}
                  type="button"
                  disabled={!item.ready}
                  className={`ef-conn-toggle-chip ${isSelected ? "active" : ""} ${!item.ready ? "disabled" : ""}`}
                  onClick={() =>
                    void handleSetActiveBackend({
                      kind: item.kind,
                      id: item.id,
                      model,
                      effort,
                    })
                  }
                  title={item.ready ? `Switch active backend to ${item.label} (${model})` : `${item.label} needs install or sign-in first`}
                >
                  <span className={`ef-dot-live ${item.ready ? (isSelected ? "cyan" : "") : "amber"}`} />
                  <span style={{ fontWeight: 600 }}>{item.label}</span>
                  <span style={{ fontSize: 12, opacity: 0.72 }}>· {model}</span>
                  {isSelected ? <span className="ef-conn-active-tag">ACTIVE</span> : null}
                </button>
              );
            })}
          </div>
        ) : null}
      </div>

      {/* Sub-Navigation Bar */}
      <div className="ef-sub-bar" style={{ marginBottom: 14 }}>
        <div className="ef-seg-group">
          <button type="button" className={`ef-seg-btn ${subTab === "subs" ? "active" : ""}`} onClick={() => setSubTab("subs")}>
            Subscriptions &amp; CLIs ({catalog?.clis.length ?? 6})
          </button>
          <button type="button" className={`ef-seg-btn ${subTab === "keys" ? "active" : ""}`} onClick={() => setSubTab("keys")}>
            API Keys &amp; Local ({catalog?.saved.length ?? 0})
          </button>
          <button type="button" className={`ef-seg-btn ${subTab === "routing" ? "active" : ""}`} onClick={() => setSubTab("routing")}>
            Models &amp; Thinking ({EF_ROLES.length} roles)
          </button>
          <button type="button" className={`ef-seg-btn ${subTab === "console" ? "active" : ""}`} onClick={() => setSubTab("console")}>
            CLI Terminal Log ({mergedLogs.length})
          </button>
        </div>
        <span className={`ef-pill-badge ${readyCount > 0 ? "emerald" : "amber"}`}>
          <span className={`ef-dot-live ${readyCount > 0 ? "" : "amber"}`} />
          {readyCount} ready · {catalog?.saved.filter((c) => c.enabled).length ?? 0} keys
        </span>
      </div>

      {/* ===== TAB 1: DIRECT BROWSER OAUTH + GUIDED SUBSCRIPTION CLIs ===== */}
      {catalog && subTab === "subs" ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          {/* Direct Browser Login Cards (One-Click OAuth / Device Flow) */}
          <div>
            <div className="ef-section-kicker" style={{ marginBottom: 8 }}>DIRECT BROWSER LOGIN (ONE-CLICK OAUTH / DEVICE FLOW)</div>
            <div className="ef-conn-grid-3">
              {[
                {
                  id: "siwc" as const,
                  targetKind: "oauth" as const,
                  targetId: "openai",
                  title: "ChatGPT Plus / Pro",
                  badge: "Plan Allowance · No API bill",
                  badgeTone: "cyan",
                  desc: "Official Sign in with ChatGPT (OAuth PKCE). Uses your paid ChatGPT Plus/Pro weekly plan allowance directly in EF Harness.",
                  conn: catalog.saved.find((c) => c.enabled && c.authKind === "sign_in_with_chatgpt") ?? null,
                },
                {
                  id: "copilot" as const,
                  targetKind: "oauth" as const,
                  targetId: "copilot",
                  title: "GitHub Copilot",
                  badge: "Copilot Plan Allowance",
                  badgeTone: "cyan",
                  desc: "Official GitHub Device OAuth flow. Uses your GitHub Copilot subscription natively without needing the CLI.",
                  conn: catalog.saved.find((c) => c.enabled && c.provider === "copilot") ?? null,
                },
                {
                  id: "openrouter" as const,
                  targetKind: "api" as const,
                  targetId: "openrouter",
                  title: "OpenRouter",
                  badge: "Pay per Token · Credits",
                  badgeTone: "amber",
                  desc: "Official PKCE flow mints a user-controlled OpenRouter key for 200+ models (Claude, GPT, Gemini, DeepSeek).",
                  conn: catalog.saved.find((c) => c.enabled && c.provider === "openrouter") ?? null,
                },
              ].map((card) => {
                const connected = card.conn !== null;
                const flow = catalog.oauthFlows.find((f) => f.provider === card.id && f.status === "pending");
                const targetKey = `${card.targetKind}:${card.targetId}`;
                const spec = catalog.apiProviders.find((p) => p.id === card.targetId);
                const models = spec?.models ?? ["gpt-4o"];
                const efforts = spec?.supportedEfforts ?? EFFORT_OPTIONS;
                const savedDef = routing.connectionDefaults[targetKey];
                const chosenModel = customModels[targetKey] ?? savedDef?.model ?? spec?.defaultModel ?? models[0] ?? "gpt-4o";
                const chosenEffort: ReasoningEffortLevel = savedDef?.effort ?? "high";
                const isCardActive = activeKey === targetKey;
                const cardTestRes = testResults[targetKey];

                return (
                  <div key={card.id} className={`ef-card ${isCardActive ? "glow-cyan" : connected ? "glow-emerald" : ""}`} style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 7, minWidth: 0 }}>
                        {connected ? <span className={`ef-dot-live ${isCardActive ? "cyan" : ""}`} /> : null}
                        <strong style={{ fontSize: 14, color: "var(--efd-text)" }}>{card.title}</strong>
                      </div>
                      <span className={`ef-pill-badge ${connected ? "emerald" : card.badgeTone}`} style={{ fontSize: 12 }}>
                        {connected ? "Connected" : card.badge}
                      </span>
                    </div>
                    {connected && card.conn?.label ? (
                      <div style={{ fontSize: 12, color: "var(--efd-emerald)", fontWeight: 600 }}>{card.conn.label}</div>
                    ) : null}
                    <div style={{ fontSize: 12, color: "var(--efd-text-muted)", lineHeight: 1.45, flex: connected ? 0 : 1 }}>{card.desc}</div>

                    {connected && !flow ? (
                      <div style={{ display: "flex", flexDirection: "column", gap: 7, paddingTop: 4, borderTop: "1px solid var(--efd-border)" }}>
                        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
                          <label className="ef-conn-field">
                            <span>Model</span>
                            <select
                              className="ef-select"
                              value={models.includes(chosenModel) ? chosenModel : "__custom__"}
                              onChange={(e) => {
                                const val = e.target.value;
                                if (val === "__custom__") return;
                                setCustomModels((prev) => ({ ...prev, [targetKey]: val }));
                                void handleUpdateConnectionDefaults(
                                  targetKey,
                                  { model: val, effort: chosenEffort },
                                  isCardActive,
                                  card.targetKind,
                                  card.targetId,
                                );
                              }}
                            >
                              {models.map((m) => (
                                <option key={m} value={m}>{m}</option>
                              ))}
                              {!models.includes(chosenModel) ? <option value="__custom__">{chosenModel}</option> : null}
                            </select>
                          </label>
                          <label className="ef-conn-field">
                            <span>Thinking Effort</span>
                            <select
                              className="ef-select"
                              value={chosenEffort}
                              onChange={(e) => {
                                const nextEff = e.target.value as ReasoningEffortLevel;
                                void handleUpdateConnectionDefaults(
                                  targetKey,
                                  { model: chosenModel, effort: nextEff },
                                  isCardActive,
                                  card.targetKind,
                                  card.targetId,
                                );
                              }}
                            >
                              {efforts.map((eff) => (
                                <option key={eff} value={eff}>{eff.toUpperCase()}</option>
                              ))}
                            </select>
                          </label>
                        </div>

                        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                          <button
                            type="button"
                            className={`ef-btn ${isCardActive ? "primary-cyan" : ""}`}
                            style={{ flex: 1 }}
                            onClick={() =>
                              void handleSetActiveBackend({
                                kind: card.targetKind,
                                id: card.targetId,
                                model: chosenModel,
                                effort: chosenEffort,
                              })
                            }
                          >
                            {isCardActive ? "✓ Active Backend" : "Use as Active"}
                          </button>
                          {card.targetKind === "oauth" ? (
                            <button
                              type="button"
                              className="ef-btn"
                              disabled={testingCli === targetKey}
                              onClick={() =>
                                void handleTestNativeTarget(
                                  targetKey,
                                  "oauth",
                                  card.targetId,
                                  card.conn?.label || card.title,
                                  chosenModel,
                                  chosenEffort,
                                )
                              }
                            >
                              {testingCli === targetKey ? "Testing…" : "✓ Test"}
                            </button>
                          ) : null}
                          <button
                            type="button"
                            className="ef-btn"
                            onClick={() => void handleStartOAuth(card.id)}
                          >
                            Reconnect
                          </button>
                        </div>

                        {cardTestRes ? (
                          <div style={{ fontSize: 12, color: cardTestRes.ok ? "var(--efd-emerald)" : "var(--efd-rose)", lineHeight: 1.4 }}>
                            <strong>{cardTestRes.ok ? "✓ Verified:" : "✕ Failed:"}</strong> {cardTestRes.text}
                            {cardTestRes.hint ? <div style={{ color: "var(--efd-text)", marginTop: 2 }}>{cardTestRes.hint}</div> : null}
                          </div>
                        ) : null}
                      </div>
                    ) : null}

                    {flow ? (
                      <div className="ef-code-box" style={{ fontSize: 12, display: "flex", flexDirection: "column", gap: 6 }}>
                        <div style={{ color: "var(--efd-cyan)" }}>{flow.message}</div>
                        {flow.userCode ? (
                          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                            <strong style={{ fontSize: 15, letterSpacing: "0.1em", color: "var(--efd-text)" }}>{flow.userCode}</strong>
                            <button type="button" className="ef-btn" style={{ padding: "2px 8px", fontSize: 12 }} onClick={() => copyText(flow.userCode!, "device code")}>
                              Copy Code
                            </button>
                          </div>
                        ) : null}
                        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                          <button type="button" className="ef-btn" style={{ padding: "3px 8px", fontSize: 12 }} onClick={() => copyText(flow.authUrl, "login URL")}>
                            Copy Login URL
                          </button>
                          <button type="button" className="ef-btn" style={{ padding: "3px 8px", fontSize: 12 }} onClick={() => void handleCancelOAuth(flow.flowId)}>
                            Cancel
                          </button>
                        </div>
                      </div>
                    ) : !connected ? (
                      <button
                        type="button"
                        className="ef-btn primary-cyan"
                        onClick={() => void handleStartOAuth(card.id)}
                      >
                        {`Connect ${card.title} in Browser`}
                      </button>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Subscription CLIs with Guided Installer + Terminal Login + Model & Thinking Selectors */}
          <div>
            <div className="ef-section-kicker" style={{ marginBottom: 8 }}>SUBSCRIPTION CLIs (CURSOR · CODEX · COPILOT · GEMINI · CLAUDE CODE)</div>
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              {catalog.clis.map((cli) => {
                const key = `cli:${cli.id}`;
                const savedDef = routing.connectionDefaults[key];
                const chosenModel = customModels[key] ?? savedDef?.model ?? cli.defaultModel;
                const chosenEffort: ReasoningEffortLevel = savedDef?.effort ?? "high";
                const chosenConcurrency = savedDef?.maxConcurrency ?? cli.defaultMaxConcurrency;
                const isActive = activeKey === key;
                const isExpanded = expandedCli === cli.id;
                const installCmd =
                  catalog.platform === "win32"
                    ? cli.install.windows
                    : catalog.platform === "darwin"
                      ? cli.install.macos
                      : cli.install.linux;
                const testRes = testResults[cli.id];
                const coveredByNativeOAuth = cli.id === "copilot" && nativeCopilotConnected && cli.status !== "ready";

                return (
                  <div key={cli.id} className={`ef-card ${isActive ? "glow-cyan" : cli.status === "ready" || coveredByNativeOAuth ? "glow-emerald" : ""}`}>
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
                        <span
                          className={`ef-dot-live ${cli.status === "ready" || coveredByNativeOAuth ? "" : cli.status === "needs_login" || cli.status === "check_failed" ? "amber" : cli.status === "checking" ? "grey" : "rose"}`}
                        />
                        <div>
                          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                            <strong style={{ fontSize: 14, color: "var(--efd-text)" }}>{cli.displayName}</strong>
                            <span className={`ef-pill-badge ${cli.billingKind === "plan_allowance" ? "cyan" : "amber"}`} style={{ fontSize: 12, padding: "2px 8px" }}>
                              {cli.billingLabel}
                            </span>
                            {cli.version ? (
                              <span style={{ fontSize: 12, color: "var(--efd-text-muted)", fontFamily: "var(--efd-mono)" }}>v{cli.version}</span>
                            ) : null}
                            <span
                              className={`ef-pill-badge ${cli.status === "ready" || coveredByNativeOAuth ? "emerald" : cli.status === "needs_login" || cli.status === "check_failed" ? "amber" : cli.status === "checking" ? "" : "rose"}`}
                              style={{ fontSize: 12, padding: "2px 8px" }}
                            >
                              {cli.status === "checking"
                                ? "Checking…"
                                : cli.status === "check_failed"
                                ? "Check failed"
                                : cli.status === "ready" && cli.buildNote
                                ? "Ready for chat · Too old for builds"
                                : cli.status === "ready"
                                ? "Ready"
                                : coveredByNativeOAuth
                                  ? "Native OAuth Active · CLI Optional"
                                  : cli.status === "needs_login"
                                    ? "Needs sign-in"
                                    : cli.status === "opt_in_required"
                                      ? "Off (Opt-In)"
                                      : "Not Installed"}
                            </span>
                          </div>
                          <div style={{ fontSize: 12, color: "var(--efd-text-muted)", marginTop: 3 }}>
                            {coveredByNativeOAuth
                              ? "Your GitHub Copilot subscription is already connected natively above — no CLI installation needed."
                              : cli.authDetail}
                            {cli.probedAt && Date.now() - cli.probedAt > 60_000 ? ` · checked ${String(Math.floor((Date.now() - cli.probedAt) / 60_000))} min ago` : ""}
                          </div>
                          {cli.buildNote ? <div style={{ fontSize: 12, color: "var(--efd-amber)", marginTop: 3 }}>{cli.buildNote}</div> : null}
                        </div>
                      </div>

                      <div style={{ display: "flex", alignItems: "center", gap: 7, flexWrap: "wrap" }}>
                        {cli.status === "ready" ? (
                          <button
                            type="button"
                            className={`ef-btn ${isActive ? "primary-cyan" : ""}`}
                            onClick={() =>
                              void handleSetActiveBackend({
                                kind: "cli",
                                id: cli.id,
                                model: chosenModel,
                                effort: chosenEffort,
                              })
                            }
                          >
                            {isActive ? "✓ Active Backend" : "Use as Active"}
                          </button>
                        ) : null}
                        <button
                          type="button"
                          className="ef-btn"
                          onClick={() => setExpandedCli(isExpanded ? null : cli.id)}
                        >
                          {isExpanded ? "Hide Setup & Models ▴" : "Setup, Models & Thinking ▾"}
                        </button>
                      </div>
                    </div>

                    {isExpanded ? (
                      <div className="ef-conn-cli-body">
                        {cli.policyNotice ? (
                          <div className="ef-code-box" style={{ borderColor: "rgba(251,191,36,0.35)", color: "var(--efd-amber)", fontSize: 12 }}>
                            <strong>Policy Notice:</strong> {cli.policyNotice}
                            {cli.requiresOptIn ? (
                              <div style={{ marginTop: 8 }}>
                                <label style={{ display: "inline-flex", alignItems: "center", gap: 8, cursor: "pointer", color: "var(--efd-text)" }}>
                                  <input
                                    type="checkbox"
                                    checked={cli.optedIn}
                                    onChange={(e) => void handleGeminiOptIn(e.target.checked)}
                                  />
                                  <span>I understand and opt in to driving my own unmodified Gemini CLI</span>
                                </label>
                              </div>
                            ) : null}
                          </div>
                        ) : null}

                        {/* Per-Subscription Model, Thinking Effort & Concurrency Controls */}
                        <div className="ef-conn-controls-grid">
                          <label className="ef-conn-field">
                            <span>Model</span>
                            <select
                              className="ef-conn-input"
                              value={cli.models.includes(chosenModel) ? chosenModel : "__custom__"}
                              onChange={(e) => {
                                const val = e.target.value;
                                if (val === "__custom__") return;
                                setCustomModels((prev) => ({ ...prev, [key]: val }));
                                void handleUpdateConnectionDefaults(
                                  key,
                                  { model: val, effort: chosenEffort, maxConcurrency: chosenConcurrency },
                                  isActive,
                                  "cli",
                                  cli.id,
                                );
                              }}
                            >
                              {cli.models.map((m) => (
                                <option key={m} value={m}>{m}</option>
                              ))}
                              <option value="__custom__">Custom model ID…</option>
                            </select>
                          </label>

                          <label className="ef-conn-field">
                            <span>Custom Model Override</span>
                            <input
                              type="text"
                              className="ef-conn-input"
                              placeholder={cli.defaultModel}
                              value={chosenModel}
                              onChange={(e) => setCustomModels((prev) => ({ ...prev, [key]: e.target.value }))}
                              onBlur={() =>
                                void handleUpdateConnectionDefaults(
                                  key,
                                  { model: chosenModel || cli.defaultModel, effort: chosenEffort, maxConcurrency: chosenConcurrency },
                                  isActive,
                                  "cli",
                                  cli.id,
                                )
                              }
                            />
                          </label>

                          <label className="ef-conn-field">
                            <span>Thinking / Reasoning Effort</span>
                            <select
                              className="ef-conn-input"
                              value={chosenEffort}
                              onChange={(e) => {
                                const eff = e.target.value as ReasoningEffortLevel;
                                void handleUpdateConnectionDefaults(
                                  key,
                                  { model: chosenModel, effort: eff, maxConcurrency: chosenConcurrency },
                                  isActive,
                                  "cli",
                                  cli.id,
                                );
                              }}
                            >
                              {cli.supportedEfforts.map((eff) => (
                                <option key={eff} value={eff}>{eff.toUpperCase()}</option>
                              ))}
                            </select>
                          </label>

                          <label className="ef-conn-field">
                            <span>Max Parallel Agents</span>
                            <select
                              className="ef-conn-input"
                              value={String(chosenConcurrency)}
                              onChange={(e) => {
                                const cap = Number(e.target.value);
                                void handleUpdateConnectionDefaults(
                                  key,
                                  { model: chosenModel, effort: chosenEffort, maxConcurrency: cap },
                                  isActive,
                                  "cli",
                                  cli.id,
                                );
                              }}
                            >
                              {[1, 2, 3, 4, 6, 8].map((n) => (
                                <option key={n} value={String(n)}>{n} agent{n > 1 ? "s" : ""}</option>
                              ))}
                            </select>
                          </label>
                        </div>

                        {/* Step-by-Step Guided Installer & Terminal Login */}
                        <div className="ef-conn-steps-box">
                          <div className="ef-section-kicker" style={{ marginBottom: 6 }}>STEP-BY-STEP CLI SETUP</div>
                          <ol style={{ margin: "0 0 10px 18px", padding: 0, fontSize: 12, color: "var(--efd-text)", lineHeight: 1.55 }}>
                            {cli.install.steps.map((step, i) => (
                              <li key={i}>{step}</li>
                            ))}
                          </ol>

                          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 8 }}>
                            <code className="ef-conn-cmd-pill">{installCmd}</code>
                            <button type="button" className="ef-btn" style={{ padding: "4px 9px", fontSize: 12 }} onClick={() => copyText(installCmd, "install command")}>
                              Copy Install
                            </button>
                            <button
                              type="button"
                              className="ef-btn"
                              style={{ padding: "4px 9px", fontSize: 12 }}
                              onClick={() => void handleLaunchInstall(cli.id)}
                            >
                              ▶ Run Install in Terminal
                            </button>
                          </div>

                          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                            <button
                              type="button"
                              className="ef-btn primary-cyan"
                              disabled={cli.requiresOptIn && !cli.optedIn}
                              onClick={() => void handleLaunchLogin(cli.id)}
                            >
                              🔑 Open Login Terminal ({cli.loginCommandText})
                            </button>
                            <button
                              type="button"
                              className="ef-btn"
                              disabled={!cli.installed || testingCli === cli.id || (cli.requiresOptIn && !cli.optedIn)}
                              onClick={() => void handleTestCli(cli)}
                            >
                              {testingCli === cli.id ? "Testing JSON Turn…" : "✓ Verify & Test 1-Line Turn"}
                            </button>
                            <button
                              type="button"
                              className="ef-btn"
                              onClick={() => void handleRefreshProbes()}
                            >
                              ↻ Re-check PATH
                            </button>
                          </div>

                          {testRes ? (
                            <div
                              className="ef-code-box"
                              style={{
                                marginTop: 8,
                                borderColor: testRes.ok ? "rgba(52,211,153,0.4)" : "rgba(244,63,94,0.4)",
                                color: testRes.ok ? "var(--efd-emerald)" : "var(--efd-rose)",
                                fontSize: 12,
                              }}
                            >
                              <div>{testRes.text}</div>
                              {testRes.hint ? <div style={{ color: "var(--efd-amber)", marginTop: 4 }}>{testRes.hint}</div> : null}
                            </div>
                          ) : null}
                        </div>
                      </div>
                    ) : null}
                  </div>
                );
              })}

              {/* Honest Policy Info Card for Google Antigravity */}
              <div className="ef-card" style={{ borderColor: "var(--efd-border-strong)", opacity: 0.92 }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
                  <div>
                    <strong style={{ fontSize: 13.5, color: "var(--efd-text)" }}>Google Antigravity (Consumer Subscription)</strong>
                    <div style={{ fontSize: 12, color: "var(--efd-text-muted)", marginTop: 3 }}>
                      Google prohibits third-party tools from proxying Antigravity consumer OAuth quotas and suspends accounts that do. To keep your Google account safe, use a <strong>Google Gemini API Key</strong> (AI Studio / Vertex) or your own opt-in unmodified <strong>Gemini CLI</strong> above.
                    </div>
                  </div>
                  <button type="button" className="ef-btn" onClick={() => setSubTab("keys")}>
                    Use Gemini API Key →
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {/* ===== TAB 2: PASTE API KEY + SAVED CONNECTIONS + LOCAL MODELS ===== */}
      {catalog && subTab === "keys" ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          {/* Saved Connections Table */}
          <div className="ef-card">
            <div className="ef-section-kicker" style={{ marginBottom: 8 }}>SAVED API KEYS &amp; OAUTH ACCOUNTS ({catalog.saved.length})</div>
            {catalog.saved.length === 0 ? (
              <div style={{ fontSize: 12.5, color: "var(--efd-text-muted)", padding: "8px 0" }}>
                No saved keys or sign-ins yet.
              </div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {catalog.saved.map((conn) => {
                  const spec = catalog.apiProviders.find((p) => p.id === conn.provider);
                  const isOAuth = conn.authKind === "sign_in_with_chatgpt" || conn.authKind === "github_device_flow";
                  const kind: RouteTarget["kind"] = isOAuth ? "oauth" : "api";
                  const key = `${kind}:${conn.provider}`;
                  const def = routing.connectionDefaults[key];
                  const chosenModel = def?.model || spec?.defaultModel || "default";
                  const chosenEffort: ReasoningEffortLevel = def?.effort || "high";
                  const isActive = activeKey === key;

                  return (
                    <div
                      key={conn.id}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 10,
                        flexWrap: "wrap",
                        padding: "10px 12px",
                        borderRadius: 10,
                        background: "var(--efd-bg-inset)",
                        border: isActive ? "1px solid rgba(34,211,238,0.5)" : "1px solid var(--efd-border)",
                      }}
                    >
                      <div>
                        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                          <span className={`ef-dot-live ${conn.enabled ? "" : "amber"}`} />
                          <strong style={{ fontSize: 13.5, color: "var(--efd-text)" }}>{conn.label || conn.provider.toUpperCase()}</strong>
                          <span className={`ef-pill-badge ${isOAuth ? "cyan" : "amber"}`} style={{ fontSize: 12 }}>
                            {isOAuth ? "Plan Allowance" : "Pay per Token"}
                          </span>
                        </div>
                        <div style={{ fontSize: 12, color: "var(--efd-text-dim)", marginTop: 2 }}>
                          Provider: {conn.provider} · Auth: {conn.authKind}
                        </div>
                      </div>

                      <div style={{ display: "flex", alignItems: "center", gap: 7, flexWrap: "wrap" }}>
                        {spec ? (
                          <>
                            <select
                              className="ef-conn-input"
                              style={{ width: 170 }}
                              value={chosenModel}
                              onChange={(e) =>
                                void handleUpdateConnectionDefaults(
                                  key,
                                  { model: e.target.value, effort: chosenEffort },
                                  isActive,
                                  kind,
                                  conn.provider,
                                )
                              }
                            >
                              {spec.models.map((m) => (
                                <option key={m} value={m}>{m}</option>
                              ))}
                            </select>
                            <select
                              className="ef-conn-input"
                              style={{ width: 92 }}
                              value={chosenEffort}
                              onChange={(e) =>
                                void handleUpdateConnectionDefaults(
                                  key,
                                  { model: chosenModel, effort: e.target.value as ReasoningEffortLevel },
                                  isActive,
                                  kind,
                                  conn.provider,
                                )
                              }
                            >
                              {spec.supportedEfforts.map((eff) => (
                                <option key={eff} value={eff}>{eff.toUpperCase()}</option>
                              ))}
                            </select>
                          </>
                        ) : null}
                        {conn.enabled ? (
                          <button
                            type="button"
                            className={`ef-btn ${isActive ? "primary-cyan" : ""}`}
                            onClick={() => void handleSetActiveBackend({ kind, id: conn.provider, model: chosenModel, effort: chosenEffort })}
                          >
                            {isActive ? "✓ Active" : "Set Active"}
                          </button>
                        ) : null}
                        <button type="button" className="ef-btn" onClick={() => void handleToggleSaved(conn.id, !conn.enabled)}>
                          {conn.enabled ? "Disable" : "Enable"}
                        </button>
                        {confirmRemoveId === conn.id ? (
                          <span role="group" aria-label="Confirm removal" style={{ display: "inline-flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                            <span style={{ fontSize: 12 }}>Delete this saved key? This cannot be undone.</span>
                            <button type="button" className="ef-btn" style={{ color: "var(--efd-rose)" }} onClick={() => void handleRemoveSaved(conn.id)}>
                              Yes, remove
                            </button>
                            <button type="button" className="ef-btn" onClick={() => setConfirmRemoveId(null)}>
                              Keep
                            </button>
                          </span>
                        ) : (
                          <button type="button" className="ef-btn" style={{ color: "var(--efd-rose)" }} onClick={() => setConfirmRemoveId(conn.id)}>
                            Remove
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Local Models (Ollama & LM Studio) */}
          <div className="ef-card">
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 8 }}>
              <span className="ef-section-kicker">LOCAL MODELS (OLLAMA · LM STUDIO · FREE ON THIS COMPUTER)</span>
              <button type="button" className="ef-btn" style={{ padding: "3px 9px", fontSize: 12 }} onClick={() => void handleRefreshProbes()}>
                ↻ Re-scan Localhost
              </button>
            </div>
            <div className="ef-grid-2">
              {catalog.localModels.map((loc) => (
                <div key={loc.id} style={{ padding: "10px 12px", borderRadius: 9, background: "var(--efd-bg-inset)", border: "1px solid var(--efd-border)" }}>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                    <strong style={{ fontSize: 13 }}>{loc.displayName}</strong>
                    <span className={`ef-pill-badge ${loc.reachable ? "emerald" : ""}`} style={{ fontSize: 12 }}>
                      {loc.reachable ? `${loc.models.length} models detected` : "Not running"}
                    </span>
                  </div>
                  <div style={{ fontSize: 12, color: "var(--efd-text-dim)", fontFamily: "var(--efd-mono)", marginTop: 3 }}>{loc.baseUrl}</div>
                  {loc.reachable && loc.models.length > 0 ? (
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 8 }}>
                      {loc.models.slice(0, 6).map((m) => (
                        <button
                          key={m}
                          type="button"
                          className="ef-btn"
                          style={{ padding: "3px 8px", fontSize: 12 }}
                          onClick={() => void handleSetActiveBackend({ kind: "local", id: loc.id, model: m, effort: "low" })}
                        >
                          Use {m}
                        </button>
                      ))}
                    </div>
                  ) : null}
                </div>
              ))}
            </div>
          </div>
        </div>
      ) : null}

      {/* ===== TAB 3: PER-ROLE MODELS & THINKING ROUTING MATRIX ===== */}
      {catalog && subTab === "routing" ? (
        <div className="ef-card">
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 10, marginBottom: 12 }}>
            <div>
              <div className="ef-section-kicker">PER-STAGE MODEL &amp; THINKING ROUTING MATRIX</div>
              <div style={{ fontSize: 12, color: "var(--efd-text-muted)", marginTop: 2 }}>
                Mix subscriptions, CLIs, API keys, and thinking levels freely (e.g. Architect on Cursor/Codex High, Workers on DeepSeek Low).
              </div>
            </div>
            <label style={{ display: "inline-flex", alignItems: "center", gap: 8, fontSize: 12, color: "var(--efd-text)", cursor: "pointer" }}>
              <input
                type="checkbox"
                checked={routing.allowPaidFallback}
                onChange={(e) => void handlePaidFallback(e.target.checked)}
              />
              <span>Allow paid API fallback when subscription allowance hits limit</span>
            </label>
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {EF_ROLES.map((role) => {
              const override = routing.roleRoutes[role.id] ?? null;
              const selectedKey = override ? `${override.kind}:${override.id}` : "__global__";
              const targetMeta = allTargets.find((t) => t.key === selectedKey);
              const models = targetMeta?.models ?? ["default"];
              const efforts = targetMeta?.efforts ?? EFFORT_OPTIONS;
              const chosenModel = override?.model ?? targetMeta?.defaultModel ?? "";
              const chosenEffort: ReasoningEffortLevel = override?.effort ?? "high";

              return (
                <div
                  key={role.id}
                  style={{
                    display: "grid",
                    gridTemplateColumns: "minmax(150px, 1.1fr) minmax(180px, 1.3fr) minmax(160px, 1.1fr) 110px",
                    gap: 10,
                    alignItems: "center",
                    padding: "9px 12px",
                    borderRadius: 9,
                    background: "var(--efd-bg-inset)",
                    border: "1px solid var(--efd-border)",
                  }}
                >
                  <div>
                    <div style={{ fontWeight: 600, fontSize: 13, color: "var(--efd-text)" }}>{role.label}</div>
                    <div style={{ fontSize: 12, color: "var(--efd-text-dim)" }}>{role.hint}</div>
                  </div>

                  <select
                    className="ef-conn-input"
                    value={selectedKey}
                    onChange={(e) => {
                      const val = e.target.value;
                      if (val === "__global__") {
                        void handleUpdateRoleRoute(role.id, null);
                        return;
                      }
                      const picked = allTargets.find((t) => t.key === val);
                      if (!picked) return;
                      void handleUpdateRoleRoute(role.id, {
                        kind: picked.kind,
                        id: picked.id,
                        model: picked.defaultModel,
                        effort: chosenEffort,
                      });
                    }}
                  >
                    <option value="__global__">Use Active Global Backend</option>
                    {allTargets.map((t) => (
                      <option key={t.key} value={t.key} disabled={!t.ready}>
                        {t.label} ({t.billingLabel}){!t.ready ? " — setup needed" : ""}
                      </option>
                    ))}
                  </select>

                  <select
                    className="ef-conn-input"
                    disabled={!override}
                    value={override ? (models.includes(chosenModel) ? chosenModel : models[0] ?? "") : ""}
                    onChange={(e) => {
                      if (!override) return;
                      void handleUpdateRoleRoute(role.id, { ...override, model: e.target.value });
                    }}
                  >
                    {override ? (
                      models.map((m) => (
                        <option key={m} value={m}>{m}</option>
                      ))
                    ) : (
                      <option value="">Inherits Global Model</option>
                    )}
                  </select>

                  <select
                    className="ef-conn-input"
                    disabled={!override}
                    value={override ? chosenEffort : "high"}
                    onChange={(e) => {
                      if (!override) return;
                      void handleUpdateRoleRoute(role.id, {
                        ...override,
                        effort: e.target.value as ReasoningEffortLevel,
                      });
                    }}
                  >
                    {efforts.map((eff) => (
                      <option key={eff} value={eff}>{eff.toUpperCase()}</option>
                    ))}
                  </select>
                </div>
              );
            })}
          </div>
        </div>
      ) : null}

      {/* ===== TAB 4: LIVE CLI TERMINAL OUTPUT CONSOLE ===== */}
      {subTab === "console" ? (
        <div className="ef-split-with-drawer">
          <div className="ef-card" style={{ display: "flex", flexDirection: "column", minHeight: 420, padding: 14 }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, marginBottom: 10 }}>
              <div>
                <div className="ef-section-kicker">LIVE CLI TERMINAL OUTPUT (SECRET-REDACTED)</div>
                <div style={{ fontSize: 12, color: "var(--efd-text-muted)", fontFamily: "var(--efd-mono)", marginTop: 2 }}>
                  {selectedLog ? `$ ${selectedLog.commandDisplay}` : "No CLI commands fired yet."}
                </div>
              </div>
              {selectedLog ? (
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <span className={`ef-pill-badge ${selectedLog.status === "completed" ? "emerald" : selectedLog.status === "running" ? "cyan" : "rose"}`}>
                    {selectedLog.status} · {formatDuration(selectedLog.elapsedMs)}
                  </span>
                  <button
                    type="button"
                    className="ef-btn"
                    style={{ padding: "3px 8px", fontSize: 12 }}
                    onClick={() => copyText(selectedLog.outputLines.join("\n"), "CLI output")}
                  >
                    Copy Output
                  </button>
                </div>
              ) : null}
            </div>

            {selectedLog?.failureHint ? (
              <div className="ef-code-box" style={{ marginBottom: 10, borderColor: "rgba(251,191,36,0.4)", color: "var(--efd-amber)", fontSize: 12 }}>
                <strong>[{selectedLog.failureClass ?? "error"}]</strong> {selectedLog.failureHint}
              </div>
            ) : null}

            <pre className="ef-conn-terminal-pre">
              {selectedLog
                ? selectedLog.outputLines.length > 0
                  ? selectedLog.outputLines.join("\n")
                  : selectedLog.status === "running"
                    ? "Waiting for CLI output… (heartbeats stream every 5s)"
                    : "(No terminal output recorded)"
                : "Run 'Verify & Test 1-Line Turn' on any CLI or start planning/coding with a CLI backend to inspect live redacted terminal output here."}
            </pre>
          </div>

          <aside className="ef-drawer">
            <div className="ef-section-kicker" style={{ marginBottom: 8 }}>RECENT CLI RUNS ({mergedLogs.length})</div>
            <div style={{ display: "flex", flexDirection: "column", gap: 6, overflowY: "auto", maxHeight: 460 }}>
              {mergedLogs.length === 0 ? (
                <div style={{ fontSize: 12, color: "var(--efd-text-dim)" }}>No runs yet.</div>
              ) : (
                mergedLogs.map((run) => (
                  <button
                    key={run.runId}
                    type="button"
                    className={`ef-reef-feed-item ${selectedLog?.runId === run.runId ? "active" : ""}`}
                    onClick={() => setSelectedRunId(run.runId)}
                  >
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                      <strong style={{ fontSize: 12, color: "var(--efd-text)" }}>{run.cliId} · {run.stage}</strong>
                      <span
                        style={{
                          fontSize: 12,
                          color: run.status === "completed" ? "var(--efd-emerald)" : run.status === "running" ? "var(--efd-cyan)" : "var(--efd-rose)",
                        }}
                      >
                        {run.status}
                      </span>
                    </div>
                    <div style={{ fontSize: 12, color: "var(--efd-text-muted)", marginTop: 2 }}>
                      {run.model} · thinking: {run.effort} · {formatDuration(run.elapsedMs)}
                    </div>
                  </button>
                ))
              )}
            </div>
          </aside>
        </div>
      ) : null}
      </details>
    </fieldset>
  );
}, sameViewExcept(HEARTBEAT_KEYS));
