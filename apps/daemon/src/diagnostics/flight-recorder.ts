import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createLocalSecretRedactor } from "@ef-harness/worker-loop";
import { redactChatText } from "../chat/send-chat.js";

export interface FailurePacketInput {
  readonly projectId?: string;
  readonly stage: string;
  readonly role: string;
  readonly featureId?: string;
  readonly model?: string;
  readonly reasoningEffort?: string;
  readonly maxOutputTokens?: number | null;
  readonly finishReason?: string;
  readonly elapsedMs?: number;
  readonly usage?: {
    readonly inputTokens?: number;
    readonly outputTokens?: number;
    readonly reasoningTokens?: number;
    readonly contentTokens?: number;
  };
  readonly inputStats?: {
    readonly promptChars?: number;
    readonly systemChars?: number;
  };
  readonly errorCode?: string;
  readonly errorMessage?: string;
  readonly parsedTopLevelKeys?: readonly string[];
  readonly rawOutput?: string;
  readonly stack?: string | undefined;
  /** Every problem found, not only the first, and which try this was. */
  readonly issues?: readonly string[];
  readonly attempt?: number;
}

/** Enough to hold a whole architecture reply. */
const RAW_REPLY_LIMIT = 200_000;

/**
 * Secret-safe failure packets and per-project run traces.
 * Optional: with no profile directory, every write is a no-op.
 */
export class FlightRecorder {
  private readonly lastReplies = new Map<string, { readonly model: string; readonly rawOutput: string }>();

  constructor(private readonly profileDir: string | undefined) {}

  /** The newest model reply of a project, held in memory so a later stage failure can show it. */
  noteModelReply(projectId: string, model: string, rawOutput: string): void {
    this.lastReplies.set(projectId, { model, rawOutput: rawOutput.slice(0, RAW_REPLY_LIMIT) });
  }

  writeFailurePacket(packet: FailurePacketInput): string | null {
    if (!this.profileDir) return null;
    const dir = path.join(this.profileDir, "logs", "failures");
    fs.mkdirSync(dir, { recursive: true });
    const stamp = Date.now();
    const name = `${stamp}-${safeToken(packet.stage)}-${safeToken(packet.role)}-${randomBytes(3).toString("hex")}.json`;
    const file = path.join(dir, name);
    const last = packet.projectId === undefined ? undefined : this.lastReplies.get(packet.projectId);
    const raw = (packet.rawOutput ?? last?.rawOutput ?? "").slice(0, RAW_REPLY_LIMIT);
    const body = {
      schema: "ef-failure-packet@1",
      ts: stamp,
      projectId: packet.projectId ?? null,
      stage: packet.stage,
      role: packet.role,
      featureId: packet.featureId ?? null,
      model: packet.model ?? last?.model ?? null,
      reasoningEffort: packet.reasoningEffort ?? null,
      maxOutputTokens: packet.maxOutputTokens ?? null,
      finishReason: packet.finishReason ?? null,
      elapsedMs: packet.elapsedMs ?? null,
      usage: packet.usage ?? null,
      inputStats: packet.inputStats ?? null,
      errorCode: redact(packet.errorCode),
      errorMessage: redact(packet.errorMessage),
      parsedTopLevelKeys: packet.parsedTopLevelKeys ?? [],
      rawOutputHead: redact(raw.slice(0, 1500)),
      rawOutputTail: redact(raw.slice(-1500)),
      rawOutput: redact(raw),
      issues: (packet.issues ?? []).map((issue) => redact(issue)),
      attempt: packet.attempt ?? null,
      stack: redact(packet.stack),
    };
    fs.writeFileSync(file, JSON.stringify(body, null, 2), "utf8");
    pruneNewest(dir, 50);
    return file;
  }

  appendRunTrace(projectId: string, event: Record<string, unknown>): void {
    if (!this.profileDir) return;
    const dir = path.join(this.profileDir, "logs", "runs");
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${safeToken(projectId)}.jsonl`);
    rotateIfLarge(file, 5 * 1024 * 1024);
    const line = JSON.stringify({ ts: Date.now(), ...redactRecord(event) });
    fs.appendFileSync(file, `${line}\n`, "utf8");
  }
}

function redact(value: string | undefined): string | null {
  if (value === undefined) return null;
  return createLocalSecretRedactor().redact(redactChatText(value));
}

function redactRecord(event: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(event)) {
    out[key] = typeof value === "string" ? createLocalSecretRedactor().redact(redactChatText(value)) : value;
  }
  return out;
}

function safeToken(value: string): string {
  const cleaned = value.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  return cleaned.slice(0, 40) || "event";
}

function pruneNewest(dir: string, keep: number): void {
  const files = fs
    .readdirSync(dir)
    .map((name) => ({ name, mtime: fs.statSync(path.join(dir, name)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime);
  for (const file of files.slice(keep)) {
    fs.rmSync(path.join(dir, file.name), { force: true });
  }
}

function rotateIfLarge(file: string, maxBytes: number): void {
  if (!fs.existsSync(file)) return;
  if (fs.statSync(file).size <= maxBytes) return;
  fs.renameSync(file, `${file}.${Date.now()}.old`);
}
