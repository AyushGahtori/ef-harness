import { FrameCodec } from "@ef-harness/ipc/transport/frame-codec.js";
import { JSON_RPC_CHANNEL } from "@ef-harness/ipc/transport/constants.js";
import {
  createDaemonSnapshot,
  parseDiscoverySection,
  parseModelsSection,
  parsePlanPreviewSection,
  parsePlanSection,
  parseProjectInfo,
  parseRuntimeSection,
  parseSteeringSection,
  parseWelcomeBackSection,
} from "../shell/daemon-store.js";
import { parseDevResume } from "../shell/dev-resume-controls.js";
import { parseLiveActivity } from "../shell/live-activity-state.js";
import type { PreloadMessagePort, ShellPortMessage } from "../shell/ports.js";
import type { DaemonEvent, DaemonSnapshot, InboxItem, RunMode } from "../shell/types.js";

export interface FramePort {
  start(): void;
  postMessage(message: unknown): void;
  addEventListener(type: "message", listener: (event: { data?: unknown }) => void): void;
}

/**
 * The badge shown before harnessd names the project. The real identity comes from `sections.project` (fusion M1
 * removed the hard-wired `m1` project, gap G7): the shell shows whatever project the snapshot is for.
 */
const UNKNOWN_PROJECT = { id: "m1", name: "EF Harness", branch: "connecting" } as const;

/** Calls that act on one project (harnessd `isProjectScoped`): an embed pinned to a project names it on each. */
const PROJECT_SCOPED_PREFIXES = ["chat.", "discovery.", "plan.", "build.", "preview.", "canvas.", "resume.", "dev."];
const PROJECT_SCOPED_METHODS = new Set(["snapshot.get", "project.resetSession", "project.setSandboxOptIn", "diff.get"]);

export function isProjectScopedMethod(method: string): boolean {
  return PROJECT_SCOPED_METHODS.has(method) || PROJECT_SCOPED_PREFIXES.some((prefix) => method.startsWith(prefix));
}

/**
 * RPC replies the shell needs to act on. `snapshot.get` is handled separately (it rebuilds the
 * whole store snapshot), and event-stream bookkeeping never needs a result callback.
 */
const FORWARDED_RPC_METHODS = new Set([
  "connections.saveKey",
  "connections.runtimeProbe",
  "connections.list",
  "connections.usage",
  "connections.catalog",
  "connections.toggle",
  "connections.remove",
  "connections.setRouting",
  "connections.setGeminiOptIn",
  "connections.cliProbe",
  "connections.cliLaunchInstall",
  "connections.cliLaunchLogin",
  "connections.cliTestTurn",
  "connections.testTarget",
  "connections.cliLogs",
  "connections.oauthStart",
  "connections.oauthStatus",
  "connections.oauthCancel",
  "chat.send",
  "discovery.answer",
  "discovery.acceptRecommended",
  "discovery.autopilot",
  "discovery.skipOrDefer",
  "discovery.rephrase",
  "project.open",
  "project.create",
  "project.resetSession",
  "project.setSandboxOptIn",
  "cockpit.explain",
  "diff.get",
  "diagnostics.metrics",
  "diagnostics.bundle",
  "diagnostics.rebuildTelemetry",
  "fetchDiffRange",
  "fetchLogChunk",
  "fetchScreenshot",
  "locateLineWindow",
  "sliceForTask",
  "readResult",
  "reconcile",
  "storeSecret",
  "runProbe",
  "run.pause",
  "plan.get",
  "plan.retry",
  "resume.run",
  "resume.status",
  "resume.exportContextBundle",
  "dev.resume",
  "dev.resumeStatus",
  "dev.exportContextBundle",
  "dev.clearCheckpoints",
  "plan.approveStart",
  "build.start",
  "build.stop",
  "build.pauseAll",
  "build.resume",
  "composer.focus.begin",
  "composer.dictation.setRecording",
  "canvas.layout.load",
  "canvas.layout.upsert",
  "canvas.layout.clearUnpinned",
  "canvas.layout.clearLevel",
  "canvas.intent.ask",
  "canvas.intent.impact",
  "canvas.intent.vocabulary",
  "canvas.intent.autoStart",
  "canvas.intent.reopen",
  "canvas.intent.highlight",
  "canvas.tabs.readOutline",
  "canvas.tabs.readiness",
  "canvas.tabs.insertNodes",
  "canvas.tabs.linkEdge",
  "canvas.architecture.snapshot",
  "canvas.architecture.publish",
  "preview.start",
  "preview.url",
  "preview.pointToFix",
  "ship.modules",
  "ship.approvalHash",
  "ship.migrationEffect",
  "ship.parseSmoke",
  "ship.vaultNames",
  "portability.modules",
  "portability.orangeSlots",
  "portability.grant",
  "portability.rehydrate",
  "projects.summary",
  "projects.setForeground",
  "swarm.events.since",
]);

/**
 * Browser MessagePort adapter. The desktop utility speaks length-prefixed frames;
 * SingleAppShell speaks JSON-RPC documents. Bytes stay queued until session
 * setup marks the pipe connected, so the first subscribe is not dropped.
 */
export class LivePreloadPort implements PreloadMessagePort {
  /**
   * The project this page is pinned to (an embedded panel opened with `&project=<id>`), or null to follow
   * harnessd's foreground project as the desktop window always did.
   */
  readonly projectId: string | null;
  sentMethods: string[] = [];
  snapshotApplied = false;
  subscribeStatus = "pending";
  onActivity: (() => void) | null = null;
  onRpcResult: ((method: string, body: unknown) => void) | null = null;
  /**
   * Extra listeners for forwarded RPC results (surfaces that own their own calls, such as All projects). Each tap
   * gets the request id of the reply, so a surface can match a reply to its own request. Taps that take two
   * arguments keep working.
   */
  readonly rpcTaps = new Set<(method: string, body: unknown, id: number) => void>();

  private connected = false;
  private port: FramePort | null = null;
  private readonly frames = new FrameCodec();
  private outbound: ShellPortMessage[] = [];
  private methods = new Map<number, string>();
  private listeners = new Set<(message: ShellPortMessage) => void>();
  private epoch = "1";

  constructor(options: { readonly projectId?: string | null } = {}) {
    this.projectId = options.projectId ?? null;
  }

  attach(port: FramePort): void {
    this.port = port;
    port.start();
    port.addEventListener("message", (event) => {
      this.onPortMessage(event.data);
    });
  }

  postMessage(message: ShellPortMessage): void {
    this.outbound.push(message);
    this.flush();
  }

  onMessage(listener: (message: ShellPortMessage) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private flush(): void {
    const port = this.port;
    if (!this.connected || !port || this.outbound.length === 0) return;
    const queued = this.outbound;
    this.outbound = [];
    for (const queuedMessage of queued) {
      const message = this.pinToProject(queuedMessage);
      const request = requestId(message);
      if (request) {
        this.methods.set(request.id, request.method);
        this.sentMethods.push(request.method);
      }
      const body = new TextEncoder().encode(JSON.stringify(message));
      port.postMessage(`bytes:${encodeBase64(encodeJsonFrame(body))}`);
    }
    this.onActivity?.();
  }

  /**
   * Adds the pinned project to a project-scoped call (`projectId`) and to the event subscription (`projectIds`),
   * so harnessd answers for this panel's project whatever the foreground is (plan section 15.4 B).
   */
  private pinToProject(message: ShellPortMessage): ShellPortMessage {
    const projectId = this.projectId;
    if (projectId === null || !("method" in message) || typeof message.method !== "string") return message;
    const record = message as unknown as Record<string, unknown>;
    const params = isRecord(record.params) ? record.params : {};
    if (message.method === "events.subscribe") {
      return { ...record, params: { ...params, projectIds: [projectId] } } as unknown as ShellPortMessage;
    }
    if (!isProjectScopedMethod(message.method) || typeof params.projectId === "string") return message;
    return { ...record, params: { ...params, projectId } } as unknown as ShellPortMessage;
  }

  private onPortMessage(data: unknown): void {
    if (isRecord(data) && data.type === "status") {
      this.connected = data.status === "connected";
      if (this.connected) this.flush();
      return;
    }
    const bytes = readBytes(data);
    if (!bytes) return;
    let decoded;
    try {
      decoded = this.frames.push(bytes);
    } catch {
      this.frames.reset();
      return;
    }
    for (const frame of decoded) {
      if (frame.channel === JSON_RPC_CHANNEL) {
        this.handleJson(new TextDecoder().decode(frame.payload));
        continue;
      }
      if (frame.streamId !== null) {
        this.emit({ jsonrpc: "2.0", method: "stream.chunk", params: { streamId: frame.streamId, bytes: frame.payload } });
      }
    }
  }

  private handleJson(text: string): void {
    let message: unknown;
    try {
      message = JSON.parse(text);
    } catch {
      return;
    }
    if (!isRecord(message)) return;
    if (message.method === "events.batch") {
      const params = isRecord(message.params) ? message.params : {};
      const epoch = typeof params.stream_epoch === "string" ? params.stream_epoch : this.epoch;
      this.epoch = epoch;
      this.emit({
        jsonrpc: "2.0",
        method: "events.batch",
        params: { stream_epoch: epoch, events: asEvents(params.events, epoch) },
      });
      this.onActivity?.();
      return;
    }
    if (typeof message.id !== "number") return;
    const method = this.methods.get(message.id);
    if (method === "snapshot.get" && "result" in message) {
      const snapshot = toSnapshot(message.result);
      if (snapshot) {
        this.epoch = snapshot.streamEpoch;
        this.snapshotApplied = true;
        this.emit({ jsonrpc: "2.0", method: "snapshot", params: { snapshot } });
      }
    }
    if (method && FORWARDED_RPC_METHODS.has(method)) {
      const body = "result" in message ? message.result : "error" in message ? message.error : null;
      this.onRpcResult?.(method, body);
      for (const tap of this.rpcTaps) tap(method, body, message.id);
    }
    if (method === "events.subscribe" && isRecord(message.result)) {
      const status = message.result.status;
      if (status === "live") this.subscribeStatus = "live";
      if (status === "resync_required") {
        this.subscribeStatus = "resync_required";
        const latest = typeof message.result.latest_seq === "number" ? message.result.latest_seq : 0;
        const epochRaw = message.result.current_stream_epoch;
        const epoch = typeof epochRaw === "number" || typeof epochRaw === "string" ? String(epochRaw) : this.epoch;
        this.epoch = epoch;
        this.emit({
          jsonrpc: "2.0",
          method: "resync_required",
          params: { stream_epoch: epoch, latest_seq: latest },
        });
      }
    }
    this.onActivity?.();
  }

  private emit(message: ShellPortMessage): void {
    for (const listener of this.listeners) listener(message);
  }

}

function requestId(message: ShellPortMessage): { id: number; method: string } | null {
  if (!("id" in message) || typeof message.id !== "number") return null;
  if (!("method" in message) || typeof message.method !== "string") return null;
  return { id: message.id, method: message.method };
}

export function snapshotFromDaemonResult(result: unknown): DaemonSnapshot | null {
  if (!isRecord(result)) return null;
  const seq = typeof result.as_of_seq === "number" ? result.as_of_seq : 0;
  const epochRaw = result.stream_epoch;
  const streamEpoch = typeof epochRaw === "number" || typeof epochRaw === "string" ? String(epochRaw) : "1";
  const sections = isRecord(result.sections) ? result.sections : {};
  // `sections.m1` is the simulated task's run view; it only tells whether something runs, never which project.
  const view = isRecord(sections.m1) ? sections.m1 : {};
  const state = typeof view.state === "string" ? view.state : "";
  const info = isRecord(sections.project) ? sections.project : null;
  const project =
    info && typeof info.projectId === "string"
      ? {
          id: info.projectId,
          name: typeof info.title === "string" ? info.title : info.projectId,
          branch: typeof info.phase === "string" ? info.phase : "",
        }
      : UNKNOWN_PROJECT;
  return createDaemonSnapshot({
    asOfSeq: seq,
    streamEpoch,
    project,
    run: runMode(state, view.live === true),
    inbox: inboxFromChat(sections.chat),
    projectInfo: sections.project === undefined ? null : parseProjectInfo(sections.project),
    discovery: sections.discovery === undefined ? null : parseDiscoverySection(sections.discovery),
    models: sections.models === undefined ? null : parseModelsSection(sections.models),
    plan: sections.plan === undefined ? null : parsePlanSection(sections.plan),
    planPreview: sections.planPreview === undefined ? null : parsePlanPreviewSection(sections.planPreview),
    runtime: sections.runtime === undefined ? null : parseRuntimeSection(sections.runtime),
    steering: sections.steering === undefined ? null : parseSteeringSection(sections.steering),
    welcomeBack: sections.welcomeBack === undefined ? null : parseWelcomeBackSection(sections.welcomeBack),
    sandboxStatus:
      isRecord(sections.sandbox) && typeof sections.sandbox.tier === "string"
        ? {
            tier: sections.sandbox.tier,
            provider: typeof sections.sandbox.provider === "string" ? sections.sandbox.provider : null,
            unsandboxedOptIn: sections.sandbox.unsandboxedOptIn === true,
          }
        : null,
    board: sections.board ?? null,
    architecture: sections.architecture ?? null,
    previewUrl: isRecord(sections.preview) && typeof sections.preview.url === "string" ? sections.preview.url : null,
    liveActivity: "liveActivity" in sections ? parseLiveActivity(sections.liveActivity) : null,
    devResume: "devResume" in sections ? parseDevResume(sections.devResume) : null,
  });
}

function toSnapshot(result: unknown): DaemonSnapshot | null {
  return snapshotFromDaemonResult(result);
}

function inboxFromChat(chat: unknown): InboxItem[] {
  if (!isRecord(chat) || !Array.isArray(chat.messages)) return [];
  const items: InboxItem[] = [];
  for (const message of chat.messages) {
    if (!isRecord(message) || typeof message.id !== "string" || typeof message.text !== "string") continue;
    if (message.role !== "user" && message.role !== "assistant") continue;
    items.push({
      id: message.id,
      bucket: "chat",
      title: message.role === "user" ? `You: ${message.text}` : message.text,
      unread: message.role === "assistant",
    });
  }
  return items;
}

function runMode(state: string, live: boolean): RunMode {
  if (!live || state.length === 0 || state === "IDLE" || state === "ACCEPTED" || state === "PARKED") return "idle";
  return "running";
}

function asEvents(value: unknown, streamEpoch: string): DaemonEvent[] {
  if (!Array.isArray(value)) return [];
  const events: DaemonEvent[] = [];
  for (const item of value) {
    if (!isRecord(item) || typeof item.seq !== "number" || typeof item.type !== "string") continue;
    events.push({
      seq: item.seq,
      streamEpoch: typeof item.streamEpoch === "string" ? item.streamEpoch : streamEpoch,
      topic: typeof item.topic === "string" ? item.topic : "run",
      type: item.type,
      payload: item.payload ?? {},
      ...(item.ephemeral === true ? { ephemeral: true } : {}),
    });
  }
  return events;
}

function readBytes(data: unknown): Uint8Array | null {
  if (typeof data === "string" && data.startsWith("bytes:")) return decodeBase64(data.slice("bytes:".length));
  if (!isRecord(data) || data.type !== "bytes" || data.encoding !== "base64" || typeof data.payload !== "string") {
    return null;
  }
  return decodeBase64(data.payload);
}

function encodeJsonFrame(payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(5 + payload.byteLength);
  new DataView(out.buffer).setUint32(0, payload.byteLength, false);
  out[4] = 0;
  out.set(payload, 5);
  return out;
}

function encodeBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let index = 0; index < bytes.byteLength; index += 1) {
    binary += String.fromCharCode(bytes[index] ?? 0);
  }
  const encode = (globalThis as { btoa?: (value: string) => string }).btoa;
  if (!encode) throw new Error("base64 encoder is unavailable");
  return encode(binary);
}

function decodeBase64(value: string): Uint8Array {
  const decode = (globalThis as { atob?: (value: string) => string }).atob;
  if (!decode) throw new Error("base64 decoder is unavailable");
  const binary = decode(value);
  const out = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) out[index] = binary.charCodeAt(index);
  return out;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
