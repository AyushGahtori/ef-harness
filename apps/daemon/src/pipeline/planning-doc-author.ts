import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { ProjectStateDb } from "@ef-harness/db";
import {
  DESIGN_DOC_PROMPT_VERSION,
  DESIGN_DOC_ROLE_PROMPT,
  DESIGN_DOC_STYLE_GUIDE,
  buildDesignDocumentBundle,
  collectKnownPaths,
  designDocumentInstruction,
  designDocumentRepairInstruction,
  validateDesignDocument,
  type DesignDocumentKind,
  type DesignDocumentSpec,
  type GoldPlanInput,
} from "@ef-harness/planner";
import type { ReasoningEffort } from "@ef-harness/worker-loop";
import { describeError } from "../diagnostics/describe-error.js";
import type { ModelGateway } from "../models/model-gateway.js";
import type { ModelSession } from "../models/model-session.js";
import {
  ModelSessionStore,
  hasSessionTables,
  sessionDbFromWriter,
} from "../models/model-session-store.js";
import type { PipelineActivitySink } from "./pipeline-activity.js";
import type { PlanningStageOptions } from "./planning-stage.js";

export interface AuthorDesignDocumentsInput {
  readonly stateDb: ProjectStateDb;
  readonly modelGateway: ModelGateway | undefined;
  readonly now: () => number;
  readonly plansDir: string;
  readonly input: GoldPlanInput;
  readonly revision: string;
  readonly projectTitle: string | undefined;
  readonly signal: AbortSignal | undefined;
  readonly onLog: PlanningStageOptions["onLog"];
  readonly onPipelineActivity: PipelineActivitySink | undefined;
  /** Max concurrent document calls after the first document warms the L0+L1 prompt cache. Defaults to 3. */
  readonly concurrency?: number;
}

export interface DesignDocumentFallback {
  readonly path: string;
  readonly problems: readonly string[];
}

export interface AuthorDesignDocumentsResult {
  readonly authored: readonly string[];
  readonly fallback: readonly DesignDocumentFallback[];
  /** Set when setup could not run at all; callers keep the deterministic files. */
  readonly skipped: string | null;
}

const DEFAULT_CONCURRENCY = 3;

const LABELS: Readonly<Record<DesignDocumentKind, string>> = {
  architecture: "architecture document",
  feature: "feature document",
  plan: "implementation plan",
};

/**
 * Writing Markdown prose from an already-settled plan needs tight output ceilings and minimal
 * reasoning tokens (not `high` thinking on Pro). Feature docs run with reasoning off on the first
 * turn and step up to `low` only on a validation repair; architecture and master-plan use `low`.
 */
function effortFor(kind: DesignDocumentKind, revising: boolean): ReasoningEffort {
  if (kind === "feature") return revising ? "low" : "off";
  return "low";
}

function maxOutputTokensFor(kind: DesignDocumentKind): number {
  return kind === "architecture" ? 6_144 : 4_096;
}

function taskProfileFor(revising: boolean): {
  readonly kind: "planning";
  readonly criticality: "normal";
  readonly retryAttempt: number;
} {
  return {
    kind: "planning",
    criticality: "normal",
    retryAttempt: revising ? 1 : 0,
  };
}

function activityText(kind: DesignDocumentKind, specPath: string): string {
  return `Writing the ${LABELS[kind]} ${specPath}`;
}

function budgetExhausted(gateway: ModelGateway): boolean {
  if (typeof gateway.routingSummary !== "function") return false;
  try {
    const summary = gateway.routingSummary();
    return (
      summary.capMicroUsd > 0 &&
      summary.spentMicroUsd + summary.reservedMicroUsd >= summary.capMicroUsd
    );
  } catch {
    return false;
  }
}

async function askDocument(
  session: ModelSession,
  spec: DesignDocumentSpec,
  instruction: string,
  args: AuthorDesignDocumentsInput,
  revising: boolean,
  part: { readonly index: number; readonly total: number },
): Promise<string> {
  const result = await session.ask({
    instruction,
    taskProfile: taskProfileFor(revising),
    effort: effortFor(spec.kind, revising),
    maxOutputTokens: maxOutputTokensFor(spec.kind),
    expectJson: false,
    stage: "planning",
    activityLabel: `${revising ? "Revising" : "Writing"} · ${spec.path}`,
    part,
    attempt: revising ? 2 : 1,
    ...(spec.featureId !== undefined ? { feature: spec.featureId } : {}),
    ...(args.signal !== undefined ? { signal: args.signal } : {}),
  });
  return result.text;
}

type DocOutcome =
  | { readonly ok: true; readonly path: string }
  | { readonly ok: false; readonly path: string; readonly problems: readonly string[]; readonly hardError?: string };

function writeDocument(plansDir: string, docPath: string, markdown: string): void {
  const filePath = path.join(plansDir, ...docPath.split("/"));
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, markdown, "utf8");
}

function readDocument(stateDb: ProjectStateDb, docPath: string): { readonly hash: string; readonly markdown: string } | null {
  try {
    const saved = JSON.parse(stateDb.getMeta(`design_doc:${docPath}`) ?? "null") as { hash?: unknown; markdown?: unknown } | null;
    return typeof saved?.hash === "string" && typeof saved.markdown === "string" ? { hash: saved.hash, markdown: saved.markdown } : null;
  } catch {
    return null;
  }
}

/** The size up to which the documents rendered from the plan say enough about an app. */
export const SMALL_PLAN = { features: 3, tasks: 30 } as const;

/**
 * Whether a model should rewrite the plan documents as prose. Nothing that builds the app reads them (workers get
 * their brief), so for a small app the rendered documents are kept and no model call is paid for.
 */
export function needsAuthoredDocuments(features: number, tasks: number): boolean {
  return features > SMALL_PLAN.features || tasks > SMALL_PLAN.tasks;
}

/**
 * Turn the structured plan into the human design documents. The structured plan has already been rendered:
 * every deterministic file exists. This pass may replace only ARCHITECTURE.md, features/*.md and master-plan.md,
 * and only when the model's Markdown passes the document contract. Any failure keeps the rendered file, so this
 * pass never fails a planning run.
 */
export async function authorDesignDocuments(
  args: AuthorDesignDocumentsInput,
): Promise<AuthorDesignDocumentsResult> {
  const skip = (reason: string): AuthorDesignDocumentsResult => {
    args.onLog?.("info", "planning.docs.skipped", { reason });
    return { authored: [], fallback: [], skipped: reason };
  };
  if (args.modelGateway === undefined || typeof args.modelGateway.sessions !== "function")
    return skip("no model gateway");
  if (budgetExhausted(args.modelGateway)) return skip("project budget exhausted");
  const sessionDb = sessionDbFromWriter(args.stateDb.writer);
  if (!hasSessionTables(sessionDb)) return skip("session tables unavailable");

  let bundle: ReturnType<typeof buildDesignDocumentBundle>;
  try {
    bundle = buildDesignDocumentBundle(
      args.input,
      args.projectTitle === undefined ? {} : { projectTitle: args.projectTitle },
    );
  } catch (error) {
    args.onLog?.("warn", "planning.docs.bundle_failed", { error: describeError(error) });
    return skip("document facts could not be assembled");
  }
  if (bundle.documents.length === 0) return skip("no documents to author");

  // A document whose facts did not change keeps the text already paid for. The architecture document is written from
  // the shared brief, the others from their own facts.
  const hashOf = (spec: DesignDocumentSpec): string =>
    createHash("sha256").update(DESIGN_DOC_PROMPT_VERSION).update(designDocumentInstruction(spec))
      .update(spec.kind === "architecture" ? JSON.stringify(bundle.shared, (_key, value: unknown) => (typeof value === "bigint" ? value.toString() : value)) : "")
      .digest("hex");
  const outcomes: (DocOutcome | undefined)[] = new Array(bundle.documents.length);
  const due: number[] = [];
  for (const [index, spec] of bundle.documents.entries()) {
    const earlier = readDocument(args.stateDb, spec.path);
    if (earlier?.hash !== hashOf(spec)) {
      due.push(index);
      continue;
    }
    writeDocument(args.plansDir, spec.path, earlier.markdown);
    outcomes[index] = { ok: true, path: spec.path };
  }
  if (due.length < bundle.documents.length) args.onLog?.("info", "planning.docs.unchanged", { kept: bundle.documents.length - due.length });
  if (due.length === 0) return { authored: bundle.documents.map((spec) => spec.path), fallback: [], skipped: null };

  let parent: ModelSession;
  try {
    const sessions = args.modelGateway.sessions(new ModelSessionStore(sessionDb, args.now));
    const parentSpec = {
      projectId: args.stateDb.projectId,
      stage: "documentation",
      key: "design-docs",
      revision: args.revision,
      role: "narrativeWriter",
      rolePrompt: DESIGN_DOC_ROLE_PROMPT,
      stageGuide: DESIGN_DOC_STYLE_GUIDE,
      snapshot: bundle.shared,
      promptVersion: DESIGN_DOC_PROMPT_VERSION,
    } as const;
    parent = sessions.open(parentSpec);
    if (parent.history().length > 0) {
      parent.close();
      parent = sessions.open(parentSpec);
    }
  } catch (error) {
    args.onLog?.("warn", "planning.docs.session_open_failed", { error: describeError(error) });
    return { authored: [], fallback: [], skipped: "document session could not be opened" };
  }

  const total = bundle.documents.length;
  let hardFailureReason: string | null = null;

  const authorOne = async (index: number): Promise<DocOutcome> => {
    const spec = bundle.documents[index]!;
    const position = { index: index + 1, total };
    if (hardFailureReason !== null) {
      return { ok: false, path: spec.path, problems: ["skipped after an earlier model call failed"] };
    }
    if (args.signal?.aborted) {
      return { ok: false, path: spec.path, problems: ["cancelled"] };
    }
    if (budgetExhausted(args.modelGateway!)) {
      return { ok: false, path: spec.path, problems: ["skipped because the project budget is exhausted"] };
    }

    args.onPipelineActivity?.({
      stage: "planning",
      kind: "step",
      status: "started",
      text: activityText(spec.kind, spec.path),
      ...position,
    });

    let child: ModelSession;
    try {
      child = parent.fork(`design-doc:${spec.id}`);
      if (child.history().length > 0) {
        child.close();
        child = parent.fork(`design-doc:${spec.id}`);
      }
    } catch (error) {
      args.onLog?.("warn", "planning.docs.fork_failed", {
        path: spec.path,
        error: describeError(error),
      });
      args.onPipelineActivity?.({
        stage: "planning",
        kind: "step",
        status: "done",
        text: `Kept the generated ${spec.path}`,
        ...position,
      });
      return { ok: false, path: spec.path, problems: ["the document session could not be forked"] };
    }

    const knownPaths = collectKnownPaths(spec.facts.paths);
    const validateOpts = { knownPaths, ...(spec.names ? { names: spec.names } : {}) };
    try {
      const first = await askDocument(child, spec, designDocumentInstruction(spec), args, false, position);
      let validation = validateDesignDocument(spec.kind, first, validateOpts);
      if (!validation.ok) {
        args.onLog?.("info", "planning.docs.repair", {
          path: spec.path,
          problems: validation.problems,
        });
        const second = await askDocument(
          child,
          spec,
          designDocumentRepairInstruction(validation.problems),
          args,
          true,
          position,
        );
        validation = validateDesignDocument(spec.kind, second, validateOpts);
      }
      if (!validation.ok) {
        args.onLog?.("warn", "planning.docs.fallback", {
          path: spec.path,
          problems: validation.problems,
        });
        args.onPipelineActivity?.({
          stage: "planning",
          kind: "step",
          status: "done",
          text: `Kept the generated ${spec.path}`,
          ...position,
        });
        return { ok: false, path: spec.path, problems: validation.problems };
      }
      writeDocument(args.plansDir, spec.path, validation.markdown);
      args.stateDb.setMeta(`design_doc:${spec.path}`, JSON.stringify({ hash: hashOf(spec), markdown: validation.markdown }));
      args.onLog?.("info", "planning.docs.authored", {
        path: spec.path,
        words: validation.words,
        paragraphs: validation.paragraphs,
      });
      args.onPipelineActivity?.({
        stage: "planning",
        kind: "step",
        status: "done",
        text: `Wrote ${spec.path} as a design document`,
        ...position,
      });
      return { ok: true, path: spec.path };
    } catch (error) {
      const described = describeError(error);
      const reasonText = error instanceof Error ? error.message : String(error);
      args.onLog?.("warn", "planning.docs.error", { path: spec.path, error: described });
      args.onPipelineActivity?.({
        stage: "planning",
        kind: "step",
        status: "done",
        text: `Kept the generated ${spec.path}`,
        ...position,
      });
      if (hardFailureReason === null) hardFailureReason = reasonText;
      return {
        ok: false,
        path: spec.path,
        problems: [`the model call failed: ${reasonText}`],
        hardError: reasonText,
      };
    } finally {
      child.close();
    }
  };

  try {
    // Run the first document alone to warm the shared L0+L1 prompt cache and
    // fail fast if the provider is unreachable, before fanning out the rest concurrently.
    const [first, ...rest] = due as [number, ...number[]];
    outcomes[first] = await authorOne(first);
    if (hardFailureReason !== null) {
      for (const i of rest) {
        outcomes[i] = {
          ok: false,
          path: bundle.documents[i]!.path,
          problems: ["skipped after an earlier model call failed"],
        };
      }
      if (rest.length > 0) {
        args.onLog?.("info", "planning.docs.stopped", {
          path: bundle.documents[first]!.path,
          remaining: rest.length,
          reason: hardFailureReason,
        });
      }
    } else if (rest.length > 0) {
      const limit = Math.max(1, Math.min(args.concurrency ?? DEFAULT_CONCURRENCY, rest.length));
      let nextIndex = 0;
      const worker = async (): Promise<void> => {
        while (true) {
          const current = rest[nextIndex];
          nextIndex += 1;
          if (current === undefined) return;
          outcomes[current] = await authorOne(current);
        }
      };
      await Promise.all(Array.from({ length: limit }, () => worker()));
      if (hardFailureReason !== null) {
        const skippedCount = outcomes.filter(
          (item) => item && !item.ok && item.problems[0] === "skipped after an earlier model call failed",
        ).length;
        if (skippedCount > 0) {
          args.onLog?.("info", "planning.docs.stopped", {
            remaining: skippedCount,
            reason: hardFailureReason,
          });
        }
      }
    }
  } finally {
    parent.close();
  }

  const authored: string[] = [];
  const fallback: DesignDocumentFallback[] = [];
  for (const outcome of outcomes) {
    if (outcome === undefined) continue;
    if (outcome.ok) authored.push(outcome.path);
    else fallback.push({ path: outcome.path, problems: outcome.problems });
  }
  return { authored, fallback, skipped: null };
}
