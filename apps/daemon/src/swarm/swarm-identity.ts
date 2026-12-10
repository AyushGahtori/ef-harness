import type { ActionVerb, ContextKind, PipelinePhase, WorkerRole } from "@ef-harness/shared-contracts";
import { SWARM_HUE_SLOTS } from "@ef-harness/shared-contracts";

/**
 * The pipeline produces one spec document (spec phase) and one architecture document (architecture phase).
 * They are the artifacts the context fill counts against, next to the decision readiness.
 */
export const EXPECTED_SPEC_ARCH_ARTIFACTS = 2;

/** Kind reported for a knowledge call that delivers nothing (failed or removed mid-way). */
export const KNOWLEDGE_FALLBACK_KIND: ContextKind = "spec";

/**
 * Context kind of one knowledge-base node, from the node's real `kind` column. Unknown kinds are `file`,
 * so a node is never dropped from the Reef for having an unfamiliar kind.
 */
export function contextKindForNode(nodeKind: unknown): ContextKind {
  const kind = typeof nodeKind === "string" ? nodeKind.toLowerCase() : "";
  if (kind.includes("decision")) return "decision";
  if (kind.includes("architecture")) return "architecture";
  if (kind.includes("discovery") || kind.includes("research")) return "discovery";
  if (kind.includes("spec") || kind.includes("requirement") || kind.includes("feature")) return "spec";
  if (kind.includes("code")) return "code";
  return "file";
}

/**
 * FNV-1a over the UTF-8 bytes of the worker id. Deterministic, so a worker keeps its hue slot for the
 * life of a project run, across restarts, and does not depend on spawn order. More than ten workers
 * share slots by design: the stage caps visible octopi, the log keeps every worker.
 */
export function hueSlotFor(workerId: string): number {
  let hash = 0x811c9dc5;
  for (const byte of Buffer.from(workerId, "utf8")) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash % SWARM_HUE_SLOTS;
}

/** `@handle` chip text: the part after the id's prefix, slugged and capped. */
export function handleFor(workerId: string): string {
  const colon = workerId.indexOf(":");
  const tail = colon >= 0 ? workerId.slice(colon + 1) : workerId;
  const slug = tail
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return `@${slug.length > 0 ? slug : "worker"}`;
}

/** Pipeline stage name (as the orchestrator emits it) -> phase thread. Research is part of the spec phase. */
export const STAGE_PHASE: Readonly<Record<string, PipelinePhase>> = {
  discovery: "discovery",
  spec_expansion: "spec",
  research: "spec",
  architecture: "architecture",
  planning: "planning",
  coding: "build",
  audit: "build",
};

/** The stage whose completion closes a phase. The spec phase closes on research, its last stage. */
export const PHASE_LAST_STAGE: Readonly<Record<PipelinePhase, string>> = {
  discovery: "discovery",
  spec: "research",
  architecture: "architecture",
  planning: "planning",
  build: "coding",
};

export const PHASE_ORDER: readonly PipelinePhase[] = ["discovery", "spec", "architecture", "planning", "build"];

export const PHASE_TITLE: Readonly<Record<PipelinePhase, string>> = {
  discovery: "Discovery",
  spec: "Spec",
  architecture: "Architecture",
  planning: "Plan",
  build: "Build",
};

/** Pipeline role accessory for a stage's model-calling worker (spec §13 decision 2). */
export const STAGE_ROLE: Readonly<Record<string, WorkerRole>> = {
  discovery: "discovery",
  spec_expansion: "spec",
  research: "spec",
  architecture: "architect",
  planning: "planner",
  audit: "tester",
};

export function threadIdFor(phase: PipelinePhase): string {
  return `phase:${phase}`;
}

export function builderWorkerId(taskId: string): string {
  return `build:${taskId}`;
}

export function stageWorkerId(stage: string): string {
  return `stage:${stage}`;
}

/**
 * Maps a worker tool call (the runtime adapter's tool name and arguments) to the Reef action verb and
 * the object it acts on. Unknown tools map to Run with the tool name, so no call is dropped.
 */
export function toolCallToAction(name: string, args: unknown): { readonly verb: ActionVerb; readonly object: string } {
  const input: Record<string, unknown> = typeof args === "object" && args !== null ? (args as Record<string, unknown>) : {};
  const text = (key: string): string | null => (typeof input[key] === "string" ? (input[key] as string) : null);
  switch (name) {
    case "read_file":
      return { verb: "Read", object: text("path") ?? text("file") ?? "file" };
    case "list":
      return { verb: "Search", object: text("glob") ?? text("path") ?? "files" };
    case "grep":
      return { verb: "Search", object: `${text("pattern") ?? "pattern"} in ${text("glob") ?? "."}` };
    case "kb.search":
      return { verb: "Search", object: text("query") ?? text("q") ?? "knowledge base" };
    case "kb.get":
      return { verb: "Read", object: text("id") ?? text("key") ?? "knowledge item" };
    case "harness.read_result":
      return { verb: "Read", object: text("resultId") ?? text("id") ?? "result" };
    case "write_new_file":
      return { verb: "Write", object: text("path") ?? "file" };
    case "str_replace":
    case "search_replace":
    case "replace_lines":
      return { verb: "Edit", object: text("path") ?? text("file") ?? "file" };
    case "apply_patch":
      return { verb: "Edit", object: text("path") ?? "patch" };
    case "harness.run":
      return { verb: "Test", object: text("checkId") ?? text("command") ?? "harness check" };
    case "harness.submit_candidate":
      return { verb: "Run", object: "candidate" };
    case "notes.update":
      return { verb: "Plan", object: "working notes" };
    default:
      return { verb: "Run", object: name };
  }
}
