/**
 * B7: before a build exists, a requested change goes to the plan, not to plain chat. The request is recorded, the design
 * and plan are made again with it, and nothing is built until the person starts it.
 */
import crypto from "node:crypto";
import path from "node:path";
import { bindKnowledgeGraph, type ProjectStateDb } from "@ef-harness/db";
import { clearCheckpoint } from "../resume/checkpoint-store.js";
import { DEFAULT_QUESTION, type Classification } from "./classify-message.js";

/** Planning states: there is no running or started build whose tasks a change could be made to. */
export function planIsRevisable(phase: string, buildApproved: boolean): boolean {
  if (phase === "stopped") return !buildApproved;
  return ["spec_expansion", "research", "architecture", "planning", "plan_preview"].includes(phase);
}

/** The change requests recorded for the plan, oldest first. The design and the task writer are given them. */
export function readPlanChanges(stateDb: ProjectStateDb): readonly { readonly id: string; readonly text: string }[] {
  try {
    const rows = stateDb.writer.all(
      "SELECT id, text FROM nodes WHERE kind = 'decision' AND status = 'active' AND json_extract(fields, '$.source') = 'plan_change' ORDER BY created_rev, id",
    ) as readonly Record<string, unknown>[];
    return rows.map((row) => ({ id: String(row.id), text: String(row.text) }));
  } catch {
    return [];
  }
}

export interface PlanRevisionPipeline {
  isRunning(): boolean;
  stop(): Promise<unknown>;
  retry(options: { readonly wait: false }): Promise<unknown>;
}

export async function revisePlan(input: {
  readonly runtime: { readonly stateDb: ProjectStateDb; readonly stateDbPath: string; readonly workItemId: string };
  readonly text: string;
  readonly sorted: Classification;
  readonly pipeline: PlanRevisionPipeline;
}): Promise<{ readonly reply: string; readonly restarted: boolean }> {
  const { runtime, sorted, pipeline } = input;
  const words = input.text.trim();
  if (sorted.kind === "control") {
    const running = pipeline.isRunning();
    if (running) await pipeline.stop();
    return { reply: running ? "Planning stopped. Finished work is kept; press Retry to carry on." : "Nothing is running, so nothing was stopped.", restarted: false };
  }
  if (sorted.kind === "unclear") return { reply: `${sorted.question ?? DEFAULT_QUESTION} Nothing has changed yet.`, restarted: false };

  const id = `dec-user-change-${Date.now().toString(36)}-${crypto.randomBytes(3).toString("hex")}`;
  bindKnowledgeGraph(runtime.stateDb).commitChangeSet({
    origin: "chat",
    author: "user",
    summary: "user change request to the plan",
    createdAt: Date.now(),
    nodes: [
      {
        op: "create",
        id,
        kind: "decision",
        title: `Change request: ${words.slice(0, 80)}`,
        text: words,
        status: "active",
        fields: { basis: "explicit", source: "plan_change" },
      },
    ],
    edges: [],
  });
  const quoted = `“${words.slice(0, 200)}”`;
  try {
    if (pipeline.isRunning()) await pipeline.stop();
    // The spec and research are kept; the design and the plan are made again so the change is in them.
    clearCheckpoint(path.dirname(runtime.stateDbPath), runtime.workItemId, "architecture");
    await pipeline.retry({ wait: false });
  } catch (error) {
    const cause = error instanceof Error ? error.message : String(error);
    return { reply: `I saved your change ${quoted}, but planning could not be restarted: ${cause}`, restarted: false };
  }
  return {
    reply: `I added ${quoted} to the plan. The design, features and tasks are being made again with it; nothing is built until you press Start build.`,
    restarted: true,
  };
}
