import fs from "node:fs";
import path from "node:path";
import { redactChatText } from "../chat/send-chat.js";
import { encodeBigInts, type DevPipelineCheckpoint } from "./checkpoint-store.js";

export interface DevContextBundle {
  readonly markdown: string;
  readonly json: Record<string, unknown>;
  readonly filePath: string;
}

export interface ContextBundleRuntime {
  readonly projectId: string;
  readonly workItemId: string;
  readonly title: string;
  readonly phase: string;
  readonly stateDbPath: string;
  readonly stateDb: {
    getMeta: (key: string) => string | null;
    writer: { all: (sql: string) => readonly unknown[] };
  };
  readonly turns: readonly { readonly role: string; readonly text: string }[];
}

export function buildDevContextBundle(
  runtime: ContextBundleRuntime,
  checkpoint: DevPipelineCheckpoint | null,
  now = Date.now(),
): DevContextBundle {
  const decisions = settledDecisions(runtime.stateDb);
  const tasks = codingRows(runtime.stateDb);
  const spec = checkpoint?.stages.spec_expansion?.expandedSpec;
  const citations = checkpoint?.stages.research?.citations ?? [];
  const architecture = checkpoint?.stages.architecture;
  const planning = checkpoint?.stages.planning;
  const failurePacket = runtime.stateDb.getMeta("pipeline_plan_snapshot");
  const plan = parseJson(failurePacket);
  const json = {
    schema: "dev-context-bundle@1",
    projectId: runtime.projectId,
    workItemId: runtime.workItemId,
    title: redact(runtime.title),
    phase: runtime.phase,
    userPrompt: redact(runtime.turns.filter((turn) => turn.role === "user").map((turn) => turn.text).join("\n\n")),
    transcript: runtime.turns.map((turn) => ({ role: turn.role, text: redact(turn.text) })),
    decisions: decisions.map((item) => ({ ...item, text: redact(item.text), title: redact(item.title) })),
    spec: spec
      ? {
          requirements: spec.requirements.length,
          rules: spec.rules.map((rule) => redact(`${rule.id}: ${rule.text}`)),
          touches: spec.touches,
        }
      : null,
    citations: citations.map((item) => ({ id: item.id, title: redact(item.title), text: redact(item.text) })),
    architecture: architecture?.accepted
      ? {
          revisionId: architecture.accepted.revisionId,
          features: architecture.accepted.lockedSkeleton.featureIds ?? [],
          wordCount: architecture.accepted.wordCount,
        }
      : architecture?.lastDraftRaw
        ? { draft: redact(architecture.lastDraftRaw).slice(0, 4_000) }
        : null,
    planning: {
      cachedFeatures: Object.keys(planning?.completedFeatures ?? {}),
      remainingNote: planning?.completedAt ? "planning complete" : "planning incomplete",
      exportedFiles: Array.isArray(plan?.exportedFiles) ? plan.exportedFiles : [],
    },
    coding: tasks,
    lastError: redact(checkpoint?.lastError ?? (typeof plan?.error === "string" ? plan.error : "")),
    failurePacketPath: typeof plan?.failurePacketPath === "string" ? plan.failurePacketPath : null,
  };
  const markdown = renderMarkdown(json);
  const dir = path.join(path.dirname(runtime.stateDbPath), "dev-checkpoints");
  fs.mkdirSync(dir, { recursive: true });
  const filePath = path.join(dir, `context-bundle-${now}.md`);
  const tmp = `${filePath}.tmp.${process.pid}`;
  fs.writeFileSync(tmp, markdown, "utf8");
  fs.renameSync(tmp, filePath);
  return { markdown, json: encodeBigInts(json) as Record<string, unknown>, filePath };
}

function renderMarkdown(json: Record<string, unknown>): string {
  const lines = [
    "# EF Harness context hand-off",
    "",
    `Project: ${String(json.title)} (${String(json.projectId)})`,
    `Phase: ${String(json.phase)}`,
    "",
    "## Original prompt",
    String(json.userPrompt || "(none)"),
    "",
    "## Discovery Q&A",
    ...((json.transcript as { role: string; text: string }[]) ?? []).map((turn) => `- ${turn.role}: ${turn.text}`),
    "",
    "## Settled decisions",
    ...((json.decisions as { id: string; basis: string; title: string; text: string }[]) ?? []).map(
      (item) => `- ${item.id} [${item.basis}] ${item.title}: ${item.text}`,
    ),
    "",
    "## Spec",
    JSON.stringify(json.spec, null, 2),
    "",
    "## Research",
    JSON.stringify(json.citations, null, 2),
    "",
    "## Architecture",
    JSON.stringify(json.architecture, null, 2),
    "",
    "## Planning",
    JSON.stringify(json.planning, null, 2),
    "",
    "## Coding",
    JSON.stringify(json.coding, null, 2),
    "",
    "## Last failure",
    String(json.lastError || "(none)"),
    json.failurePacketPath ? `Packet: ${String(json.failurePacketPath)}` : "",
  ];
  return lines.filter((line) => line !== undefined).join("\n");
}

function settledDecisions(stateDb: ContextBundleRuntime["stateDb"]): Array<{ id: string; basis: string; title: string; text: string }> {
  try {
    const rows = stateDb.writer.all("SELECT id, title, text, fields FROM nodes") as readonly Record<string, unknown>[];
    const out: Array<{ id: string; basis: string; title: string; text: string }> = [];
    for (const row of rows) {
      const fields = parseRecord(row.fields);
      if (!fields || fields.status !== "settled" || typeof row.id !== "string") continue;
      out.push({
        id: row.id,
        basis: typeof fields.basis === "string" ? fields.basis : "",
        title: typeof row.title === "string" ? row.title : "",
        text: typeof row.text === "string" ? row.text : "",
      });
    }
    return out;
  } catch {
    return [];
  }
}

function codingRows(stateDb: ContextBundleRuntime["stateDb"]): Array<{ task: string; state: string }> {
  try {
    const rows = stateDb.writer.all("SELECT task, state FROM task_runtime") as readonly Record<string, unknown>[];
    return rows.map((row) => ({
      task: typeof row.task === "string" ? row.task : "",
      state: typeof row.state === "string" ? row.state : "",
    }));
  } catch {
    return [];
  }
}

function parseRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value === "string") {
    try {
      return parseRecord(JSON.parse(value));
    } catch {
      return null;
    }
  }
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  return null;
}

function parseJson(value: string | null): Record<string, unknown> | null {
  return parseRecord(value);
}

function redact(value: string): string {
  return redactChatText(value);
}
