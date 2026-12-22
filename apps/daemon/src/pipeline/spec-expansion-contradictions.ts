/** Spec expansion: pre-model contradiction detection and contradicts edges. */

import { type EdgeCreate, type KnowledgeGraphRepo, type ProjectStateDb } from "@ef-harness/db";
import {
  CatalogRuleChecker,
  FiveLayerContradictionChecker,
  FiveLayerContradictionEngine,
  InMemoryContradictionStore,
  releaseSpecExpansionZ3,
  solveSchedule,
  type ArchitecturalConstraint,
  type CatalogRuleEntry,
  type ContradictionReport,
  type MaterializedRequirement,
  type MatrixCellRecord,
  type ScheduleClaim,
  type ScheduleSolveResult,
} from "@ef-harness/spec-expansion";
import type { ParsedDecisionInfo, SpecExpansionConflict } from "./spec-expansion-stage.js";
import { asRecord, QUIET_CONTRADICTION_MODEL } from "./spec-expansion-support.js";

export async function runPreModelContradictions(input: {
  readonly stateDb: ProjectStateDb;
  readonly repo: KnowledgeGraphRepo;
  readonly workItemId: string;
  readonly decisions: readonly ParsedDecisionInfo[];
  readonly matrixCells: readonly MatrixCellRecord[];
  readonly requirements: readonly MaterializedRequirement[];
  readonly catalogRules: readonly CatalogRuleEntry[];
  readonly extraConstraints: readonly ArchitecturalConstraint[];
  readonly disableWasm: boolean;
  readonly timeoutMs?: number;
}): Promise<{
  readonly z3Result: ScheduleSolveResult;
  readonly conflicts: readonly SpecExpansionConflict[];
  readonly report: ContradictionReport;
}> {
  let z3Result: ScheduleSolveResult;
  try {
    const claims = extractScheduleClaims(input.requirements, input.decisions);
    z3Result = await solveSchedule(claims, {
      disableWasm: input.disableWasm,
      ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
    });

    if (!input.disableWasm) {
      await new FiveLayerContradictionChecker(input.stateDb)
        .check(input.workItemId)
        .catch(() => undefined);
    }
  } finally {
    await releaseSpecExpansionZ3();
  }

  const inbox = new MemoryContradictionInbox();
  const store = new InMemoryContradictionStore();

  for (const decision of input.decisions) {
    store.commitChangeSet({
      origin: "kernel",
      author: "spec-expansion",
      summary: `Seed ${decision.nodeId}`,
      nodes: [
        {
          op: "create",
          id: decision.nodeId,
          kind: "decision",
          title: decision.title,
          text: decision.value ?? decision.text,
          status: decision.status === "settled" ? "active" : "draft",
          fields: {
            basis: decision.rawBasis ?? "derived",
            selectedOptionId: decision.selectedOptionId ?? decision.value ?? "",
            groupId: decision.groupId ?? decision.criterionId,
            criterionId: decision.criterionId,
            ...(decision.constraints.length > 0 ? { constraints: decision.constraints } : {}),
          },
        },
      ],
    });
  }

  for (const req of input.requirements) {
    store.commitChangeSet({
      origin: "kernel",
      author: "spec-expansion",
      summary: `Seed ${req.id}`,
      nodes: [
        {
          op: "create",
          id: req.id,
          kind: "spec_item",
          title: req.id,
          text: req.text,
          status: req.status === "active" ? "active" : "draft",
          fields: {
            basis: req.basis,
            ears_text: req.earsText,
          },
        },
      ],
    });
  }

  const catalogChecker = new CatalogRuleChecker();
  void catalogChecker;

  const engine = new FiveLayerContradictionEngine({
    graph: store,
    inbox,
    catalog: { listRules: () => input.catalogRules },
    matrices: { listCells: () => input.matrixCells },
    filler: { listMaterializedRequirements: () => input.requirements },
    model: QUIET_CONTRADICTION_MODEL,
  });

  const report = engine.check(
    input.extraConstraints.length > 0 ? { constraints: input.extraConstraints } : {},
  );

  const conflictMap = new Map<string, SpecExpansionConflict>();

  if (z3Result.status === "unsat" && z3Result.unsatCore.length > 0) {
    const criterionIds = resolveCriterionIds(z3Result.unsatCore, input.decisions, input.repo);
    const id = `L4:z3_schedule:${[...z3Result.unsatCore].sort().join("+")}`;
    conflictMap.set(id, {
      id,
      layer: 4,
      nodeIds: [...z3Result.unsatCore],
      criterionIds,
      plainEnglishConflict: `Schedule constraints conflict across ${criterionIds.join(" and ")}.`,
      concreteCounterexample: `Z3 (${z3Result.backend}) returned UNSAT for nodes: ${z3Result.unsatCore.join(", ")}.`,
      resolutionOptions: criterionIds.map((c) => `Adjust ${c} so schedule ordering holds`),
    });
  }

  for (const draft of report.detected) {
    const criterionIds = resolveCriterionIds(draft.nodeIds, input.decisions, input.repo);
    conflictMap.set(draft.id, {
      id: draft.id,
      layer: draft.layer,
      nodeIds: draft.nodeIds,
      criterionIds,
      plainEnglishConflict: draft.plainEnglishConflict,
      concreteCounterexample: draft.concreteCounterexample,
      resolutionOptions: draft.resolutionOptions,
    });
  }

  // WP13: plain rules over the settled answers (no model call). Each conflict offers two options for the owner to pick.
  for (const conflict of plainContradictionConflicts({ decisions: input.decisions, requirements: input.requirements })) {
    conflictMap.set(conflict.id, conflict);
  }

  if (conflictMap.size > 0) {
    writeContradictsEdges(
      input.repo,
      [...conflictMap.values()].flatMap((c) => c.nodeIds),
    );
  } else {
    retireContradictsEdges(input.repo);
  }

  return {
    z3Result,
    conflicts: [...conflictMap.values()],
    report,
  };
}

const NO_LOGIN = /\b(no|without( a| any)?) (log[- ]?in|sign[- ]?in|user accounts?|accounts?)\b|\bsingle shared (user )?(role|account)\b/i;
const SEPARATE_PEOPLE = /\bownership\b|\bowner[- ]only\b|\badmin(istrator)?s?\b|\bmultiple (user )?roles\b|\brole[- ]based\b|\bper[- ]user\b/i;

const PROVIDER_NAMES = /\b(stripe|firebase|supabase|auth0|twilio|sendgrid|mailgun|paypal|aws|azure)\b/i;

/**
 * WP13 plain rules. A settled one-time order cannot coexist with Stripe subscriptions; "no external integrations" cannot
 * coexist with a settled provider; an over-budget rule that shows a dollar figure cannot coexist with a disclosure that says
 * there is no number. Each conflict offers two options.
 */
export function plainContradictionConflicts(input: {
  readonly decisions: readonly ParsedDecisionInfo[];
  readonly requirements: readonly MaterializedRequirement[];
}): SpecExpansionConflict[] {
  const settled = input.decisions.filter((decision) => decision.status === "settled");
  const answerOf = (decision: ParsedDecisionInfo): string => (decision.value ?? decision.text).trim().toLowerCase();
  const out: SpecExpansionConflict[] = [];

  const subscriptions = settled.find((d) => d.criterionId === "billing.activation" && answerOf(d) === "stripe_subscriptions");
  const oneTime = settled.find((d) => d.criterionId === "project.checkout_order_scope" && /one[-_ ]?time/i.test(`${d.value ?? ""} ${d.text}`));
  if (subscriptions !== undefined && oneTime !== undefined) {
    out.push({
      id: "WP13:billing-subscriptions-vs-one-time-order",
      layer: 1,
      nodeIds: [subscriptions.nodeId, oneTime.nodeId],
      criterionIds: [subscriptions.criterionId, oneTime.criterionId],
      plainEnglishConflict: "Billing is set to Stripe subscriptions, but the checkout is a one-time order.",
      concreteCounterexample: "A subscription bills every period; a one-time order is paid once. The plan cannot be both.",
      resolutionOptions: ["Sell one-time orders only, with no subscriptions", "Sell subscriptions instead, and change the checkout to recurring"],
    });
  }

  const noExternal = settled.find((d) => d.criterionId === "integrations.external" && answerOf(d) === "none");
  if (noExternal !== undefined) {
    const named = settled.filter((d) => d.nodeId !== noExternal.nodeId && PROVIDER_NAMES.test(`${d.value ?? ""} ${d.text}`));
    const first = named[0];
    if (first !== undefined) {
      const provider = PROVIDER_NAMES.exec(`${first.value ?? ""} ${first.text}`)?.[1] ?? "an outside provider";
      out.push({
        id: "WP13:no-external-integrations-vs-provider",
        layer: 1,
        nodeIds: [noExternal.nodeId, ...named.map((d) => d.nodeId)],
        criterionIds: [noExternal.criterionId, ...named.map((d) => d.criterionId)],
        plainEnglishConflict: `External integrations are set to none, but ${provider} is named in a settled answer.`,
        concreteCounterexample: `The plan would need ${provider} while also promising no outside services.`,
        resolutionOptions: [`Add ${provider} to the integrations`, `Remove ${provider} from the settled answers`],
      });
    }
  }

  // P9: "no login, one shared role" cannot coexist with owners, admins or different roles.
  const noLogin = settled.find((d) => NO_LOGIN.test(answerOf(d)));
  if (noLogin !== undefined) {
    const roles = settled.find((d) => d.nodeId !== noLogin.nodeId && !NO_LOGIN.test(answerOf(d)) && SEPARATE_PEOPLE.test(answerOf(d)));
    if (roles !== undefined) {
      const shown = (d: ParsedDecisionInfo): string => (d.value ?? d.text).trim();
      out.push({
        id: "WP13:no-login-vs-separate-people",
        layer: 1,
        nodeIds: [noLogin.nodeId, roles.nodeId],
        criterionIds: [noLogin.criterionId, roles.criterionId],
        plainEnglishConflict: `One answer says "${shown(noLogin)}", another says "${shown(roles)}".`,
        concreteCounterexample: "Without a sign-in the app cannot tell people apart, so it cannot give them owners or different rights.",
        resolutionOptions: ["No sign-in: everyone who opens the app can do everything", "Add a sign-in, so each person has their own rights"],
      });
    }
  }

  const overBudget = [
    ...settled.map((d) => ({ id: d.nodeId, criterionId: d.criterionId, text: `${d.value ?? ""} ${d.text}` })),
    ...input.requirements.map((r) => ({ id: r.id, criterionId: r.id, text: `${r.text} ${r.earsText}` })),
  ].filter((item) => /over[- ]budget/i.test(item.text));
  const shows = overBudget.find((item) => /\$\s?\d/.test(item.text));
  const noNumber = overBudget.find((item) => item.id !== shows?.id && /no number/i.test(item.text));
  if (shows !== undefined && noNumber !== undefined) {
    out.push({
      id: "WP13:over-budget-amount-vs-no-number-disclosure",
      layer: 1,
      nodeIds: [shows.id, noNumber.id],
      criterionIds: [shows.criterionId, noNumber.criterionId],
      plainEnglishConflict: "The over-budget rule shows a dollar amount, but the over-budget disclosure says there is no number.",
      concreteCounterexample: "The user would see a figure in one place and be told there is none in another.",
      resolutionOptions: ["Show the over-budget amount in the disclosure", "Remove the dollar amount from the over-budget rule"],
    });
  }
  return out;
}

class MemoryContradictionInbox {
  private readonly items = new Map<
    string,
    Parameters<FiveLayerContradictionEngine["check"]> extends never ? never : ConflictItem
  >();

  upsertConflict(item: ConflictItem): void {
    this.items.set(item.id, { ...item, status: "open", resolvedAt: null });
  }

  resolveConflict(id: string, resolvedAt: number): void {
    const current = this.items.get(id);
    if (!current) return;
    this.items.set(id, { ...current, status: "answered", resolvedAt });
  }

  listOpenConflicts(): readonly ConflictItem[] {
    return [...this.items.values()].filter((item) => item.status === "open");
  }
}

interface ConflictItem {
  readonly id: string;
  readonly kind: "conflict";
  readonly status: "open" | "answered";
  readonly priority: number;
  readonly subject: string;
  readonly createdAt: number;
  readonly resolvedAt: number | null;
  readonly payload: {
    readonly layer: 1 | 2 | 3 | 4 | 5;
    readonly minimalCoreNodeIds: readonly string[];
    readonly plainEnglishConflict: string;
    readonly concreteCounterexample: string;
    readonly resolutionOptions: readonly string[];
    readonly ruleId: string;
  };
}

function writeContradictsEdges(repo: KnowledgeGraphRepo, nodeIds: readonly string[]): void {
  const unique = [...new Set(nodeIds)].filter((id) => repo.getNode(id) !== null).sort();
  if (unique.length < 2) return;
  const rev = repo.currentRevision();
  const current = listCurrentEdges(repo, rev).filter((edge) => edge.type === "contradicts");
  const existing = new Set(current.map((edge) => `${edge.src}\0${edge.dst}`));
  const edges: EdgeCreate[] = [];
  for (let i = 0; i < unique.length; i += 1) {
    for (let j = i + 1; j < unique.length; j += 1) {
      const src = unique[i]!;
      const dst = unique[j]!;
      if (existing.has(`${src}\0${dst}`)) continue;
      edges.push({ op: "create", src, type: "contradicts", dst });
    }
  }
  if (edges.length === 0) return;
  repo.commitChangeSet({
    origin: "kernel",
    author: "spec-expansion",
    summary: "Record contradiction edges",
    edges,
  });
}

function retireContradictsEdges(repo: KnowledgeGraphRepo): void {
  const rev = repo.currentRevision();
  const current = listCurrentEdges(repo, rev).filter((edge) => edge.type === "contradicts");
  if (current.length === 0) return;
  repo.commitChangeSet({
    origin: "kernel",
    author: "spec-expansion",
    summary: "Retire resolved contradiction edges",
    edges: current.map((edge) => ({
      op: "retire" as const,
      src: edge.src,
      type: edge.type,
      dst: edge.dst,
    })),
  });
}

export function listCurrentEdges(
  repo: KnowledgeGraphRepo,
  rev: number,
): Array<{ src: string; type: string; dst: string }> {
  const edges: Array<{ src: string; type: string; dst: string }> = [];
  let after: string | undefined;
  for (;;) {
    const page = repo.getEdgesAsOf(
      rev,
      after === undefined ? { limit: 400 } : { limit: 400, after },
    );
    edges.push(...page.edges);
    if (!page.hasMore || page.nextCursor === null) break;
    after = page.nextCursor;
  }
  return edges;
}

function resolveCriterionIds(
  nodeIds: readonly string[],
  decisions: readonly ParsedDecisionInfo[],
  repo: KnowledgeGraphRepo,
): string[] {
  const ids = new Set<string>();
  for (const nodeId of nodeIds) {
    ids.add(deriveCriterionId(nodeId, decisions, repo));
  }
  return [...ids];
}

export function deriveCriterionId(
  nodeId: string,
  decisions: readonly ParsedDecisionInfo[],
  repo?: KnowledgeGraphRepo,
): string {
  const direct = decisions.find((d) => d.nodeId === nodeId);
  if (direct) return direct.criterionId;

  if (repo) {
    const node = repo.getNode(nodeId);
    const fields = asRecord(node?.fields);
    if (fields) {
      if (typeof fields.criterionId === "string" && fields.criterionId.length > 0) {
        return fields.criterionId;
      }
      if (typeof fields.criterion === "string" && fields.criterion.length > 0) {
        return fields.criterion;
      }
    }
  }

  const parts = nodeId.split(":");
  if (parts.length >= 3 && (parts[0] === "spec" || parts[0] === "decision")) {
    return parts.slice(2).join(":");
  }
  return decisions[0]?.criterionId ?? nodeId;
}

function extractScheduleClaims(
  requirements: readonly MaterializedRequirement[],
  decisions: readonly ParsedDecisionInfo[],
): ScheduleClaim[] {
  const claims: ScheduleClaim[] = [];
  const seenNodes = new Set<string>();

  for (const req of requirements) {
    if (req.status !== "active") continue;
    const text = `${req.text}\n${req.earsText}`;
    const cutoff = firstClock(text, /\border[_ ]cutoff\s*=\s*(\d{1,2}:\d{2}\s*(?:am|pm)?)/gi);
    const print = firstClock(text, /\bprints at\s+(\d{1,2}:\d{2}\s*(?:am|pm)?)/gi);
    if (cutoff !== null) {
      claims.push({
        id: `c${String(claims.length)}`,
        nodeId: req.id,
        key: "order_cutoff",
        minutes: cutoff,
      });
      seenNodes.add(req.id);
    }
    if (print !== null) {
      claims.push({
        id: `c${String(claims.length)}`,
        nodeId: req.id,
        key: "kitchen_print",
        minutes: print,
      });
      seenNodes.add(req.id);
    }
  }

  for (const decision of decisions) {
    if (decision.status !== "settled") continue;
    const specId = `spec:${decision.workItemId ?? ""}:${decision.criterionId}`;
    if (seenNodes.has(decision.nodeId) || seenNodes.has(specId)) continue;
    const raw = `${decision.criterionId} ${decision.value ?? decision.text}`;
    const clock = firstClock(raw, /(\d{1,2}:\d{2}\s*(?:am|pm)?)/gi);
    if (clock === null) continue;
    const keyLower = decision.criterionId.toLowerCase();
    if (keyLower.includes("cutoff")) {
      claims.push({
        id: `c${String(claims.length)}`,
        nodeId: decision.nodeId,
        key: "order_cutoff",
        minutes: clock,
      });
    } else if (keyLower.includes("print")) {
      claims.push({
        id: `c${String(claims.length)}`,
        nodeId: decision.nodeId,
        key: "kitchen_print",
        minutes: clock,
      });
    }
  }

  return claims;
}

function firstClock(text: string, pattern: RegExp): number | null {
  for (const match of text.matchAll(pattern)) {
    const token = match[1];
    if (!token) continue;
    const parsed = parseClock(token);
    if (parsed !== null) return parsed;
  }
  return null;
}

function parseClock(token: string): number | null {
  const match = /^(\d{1,2}):(\d{2})\s*(am|pm)?$/i.exec(token.trim());
  if (!match) return null;
  let hour = Number(match[1]);
  const minute = Number(match[2]);
  if (!Number.isInteger(hour) || !Number.isInteger(minute) || minute > 59 || hour > 23) return null;
  const meridiem = match[3]?.toLowerCase();
  if (meridiem === "am") {
    if (hour > 12) return null;
    if (hour === 12) hour = 0;
  } else if (meridiem === "pm") {
    if (hour > 12) return null;
    if (hour < 12) hour += 12;
  }
  return hour * 60 + minute;
}

export function scheduleAwareText(criterionId: string, value: string): string {
  const key = criterionId.toLowerCase();
  if (key.includes("cutoff")) return `order_cutoff = ${value}`;
  if (key.includes("print")) return `Kitchen prints at ${value}`;
  return `${criterionId} is ${value}`;
}
