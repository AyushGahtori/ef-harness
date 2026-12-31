import crypto from "node:crypto";
import { bindKnowledgeSearch, type ProjectStateDb } from "@ef-harness/db";

type Params = { type: "object"; properties: Record<string, unknown>; required?: string[] };
const text = (description: string) => ({ type: "string", description });
const integer = (description: string) => ({ type: "integer", description });
const bool = (description: string) => ({ type: "boolean", description });
const stringArray = (description: string) => ({ type: "array", items: { type: "string" }, description });
const params = (properties: Record<string, unknown>, required: string[] = []): Params => ({
  type: "object",
  properties,
  ...(required.length > 0 ? { required } : {}),
});

const kbLookupParams = params({
  query: text("Words or identifiers to search for, in your own wording."),
  id: text("Exact record id, if known."),
  kinds: stringArray("Optional node kinds to filter by (e.g. decision, contract, rule, spec_item, arch_node, edge_case)."),
  feature: text("Optional feature id or slug to scope results."),
  offset: integer("Character offset into a long record body for pagination (default 0)."),
  maxChars: integer("Max characters of record text to return (default 4000, max 16000)."),
});

/** Schema and description for the harness and knowledge tools. A model cannot call a tool it has no parameters for. */
export function harnessToolSpec(name: string): { description: string; parameters: Params } | null {
  if (name === "kb.search") {
    return {
      description: "Search the project's authoritative owner decisions, contracts, schemas, specs, and rules.",
      parameters: kbLookupParams,
    };
  }
  if (name === "kb.get_decisions") {
    return {
      description: "Read settled owner decisions and binding project rules for a topic or feature.",
      parameters: params({
        query: text("Topic, rule, or decision keywords."),
        feature: text("Optional feature id to scope decisions."),
        offset: integer("Character offset for pagination."),
        maxChars: integer("Max characters per record (max 16000)."),
      }),
    };
  }
  if (name === "kb.get_contract") {
    return {
      description: "Read an API, route, event, or interface contract and its linked records.",
      parameters: params({
        id: text("Exact contract id, if known."),
        query: text("Route, symbol, or contract name."),
        feature: text("Optional feature id."),
        offset: integer("Character offset for pagination."),
        maxChars: integer("Max characters per record (max 16000)."),
      }),
    };
  }
  if (name === "kb.get_schema") {
    return {
      description: "Read database table, column, and schema specifications from the project knowledge base.",
      parameters: params({
        query: text("Table name, column, or entity keywords."),
        feature: text("Optional feature id."),
        offset: integer("Character offset for pagination."),
        maxChars: integer("Max characters per record (max 16000)."),
      }),
    };
  }
  if (name.startsWith("kb.")) {
    return {
      description: "Read a project record and what it links to, by id or words.",
      parameters: kbLookupParams,
    };
  }
  if (name === "harness.record_assumption") {
    return {
      description:
        "Record a low- or medium-impact implementation assumption ONLY after verifying no authoritative decision/contract/rule exists in the KB. High-impact assumptions are rejected and must be escalated.",
      parameters: params(
        {
          topic: text("Short topic label (e.g. 'toast duration' or 'empty state copy')."),
          assumption: text("The exact assumption being made and how code implements it."),
          impact: {
            type: "string",
            enum: ["low", "medium", "high"],
            description: "Impact level: low (cosmetic/copy), medium (local behavior), high (auth/data/security/billing — will be rejected).",
          },
          kbQuery: text("The kb.search query you already ran to verify no record exists."),
        },
        ["topic", "assumption", "impact"],
      ),
    };
  }
  if (name === "harness.request_dependency") {
    return {
      description:
        "Add an npm package that is missing from package.json. EF installs it at once, with install scripts off, and adds it to package.json: then import it, and do not edit package.json or run npm/pnpm install yourself. When installs are not allowed for this project the request is only recorded for the owner.",
      parameters: params(
        {
          packageName: text("Exact npm package name (e.g. 'lucide-react' or '@radix-ui/react-dialog')."),
          version: text("Optional semver range (e.g. '^0.468.0')."),
          reason: text("Why existing installed packages or Node built-ins cannot satisfy this requirement."),
          dev: bool("True if this is a devDependency."),
        },
        ["packageName", "reason"],
      ),
    };
  }
  if (name === "harness.ask_owner") {
    return {
      description: "Record a question for the owner. They do not answer during this attempt.",
      parameters: params({ question: text("The question."), criterionId: text("Requirement it is about.") }, ["question"]),
    };
  }
  if (name === "harness.flag_blocked") {
    return { description: "Report that this task cannot be done as written.", parameters: params({ reason: text("Why.") }, ["reason"]) };
  }
  if (name === "harness.dispute_test") {
    return {
      description: "Report a check you believe is wrong.",
      parameters: params({ checkId: text("The check."), counterexample: text("Why it is wrong.") }, ["checkId", "counterexample"]),
    };
  }
  if (name === "harness.read_log") {
    return {
      description: "Read the log of an earlier command.",
      parameters: params({ artifactId: text("Log id from the command result."), query: text("Optional filter.") }, ["artifactId"]),
    };
  }
  return null;
}

export interface KnowledgeLink {
  readonly type: string;
  readonly direction: "out" | "in";
  readonly targetId: string;
}

export interface KnowledgeRecord {
  readonly id: string;
  readonly kind: string;
  readonly version: number;
  readonly title: string;
  readonly text: string;
  readonly totalChars: number;
  readonly offset: number;
  readonly truncated: boolean;
  readonly nextOffset: number | null;
  readonly basis?: string;
  readonly feature?: string;
  readonly fields?: Record<string, unknown>;
  readonly links?: readonly KnowledgeLink[];
}

export interface WorkerKnowledgeLookupInput {
  readonly id?: string | undefined;
  readonly query?: string | undefined;
  readonly kinds?: readonly string[] | undefined;
  readonly feature?: string | undefined;
  readonly offset?: number | undefined;
  readonly maxChars?: number | undefined;
  readonly toolName?: string | undefined;
}

export interface WorkerKnowledgeOptions {
  readonly attemptId?: string | undefined;
  readonly defaultFeature?: string | undefined;
}

const MAX_RECORDS = 8;
const DEFAULT_MAX_TEXT = 4_000;
const HARD_MAX_TEXT = 16_000;
const MAX_FIELDS_CHARS = 3_200;

const EXPANDABLE_EDGE_TYPES = new Set([
  "produces_contract",
  "consumes_contract",
  "obeys",
  "implements",
  "handles_edge_case",
  "derived_from",
]);

const STOP_WORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "what", "when", "where", "which",
  "does", "will", "should", "could", "would", "have", "has", "been", "into", "about",
  "how", "are", "was", "were", "can", "not", "use", "using", "need", "needs", "only",
  "make", "sure", "also", "then", "than", "their", "there", "these", "those",
]);

function splitSearchTerms(raw: string): string[] {
  const expanded = raw
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_\-/.:]+/g, " ")
    .toLowerCase();
  const tokens = expanded.match(/[\p{L}\p{N}]{2,}/gu) ?? [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const token of tokens) {
    if (token.length < 3 && !/^\d+$/.test(token)) continue;
    if (STOP_WORDS.has(token)) continue;
    if (!seen.has(token)) {
      seen.add(token);
      out.push(token);
    }
  }
  return out;
}

function safePublicFields(raw: string | null): Record<string, unknown> | undefined {
  if (!raw || raw.trim().length === 0) return undefined;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (/sealed|held_back|hidden|secret|password/i.test(key)) continue;
      out[key] = value;
    }
    if (Object.keys(out).length === 0) return undefined;
    const serialized = JSON.stringify(out);
    if (serialized.length <= MAX_FIELDS_CHARS) return out;
    return { _truncated: true, preview: serialized.slice(0, MAX_FIELDS_CHARS) };
  } catch {
    return undefined;
  }
}

function clampPagination(offsetInput?: number, maxCharsInput?: number): { offset: number; maxChars: number } {
  const offset = typeof offsetInput === "number" && Number.isFinite(offsetInput) && offsetInput > 0 ? Math.floor(offsetInput) : 0;
  const maxChars =
    typeof maxCharsInput === "number" && Number.isFinite(maxCharsInput) && maxCharsInput > 0
      ? Math.min(HARD_MAX_TEXT, Math.max(200, Math.floor(maxCharsInput)))
      : DEFAULT_MAX_TEXT;
  return { offset, maxChars };
}

function resolveKindsForTool(toolName?: string, explicitKinds?: readonly string[]): readonly string[] | undefined {
  if (explicitKinds && explicitKinds.length > 0) return explicitKinds;
  if (toolName === "kb.get_decisions") return ["decision", "rule"];
  if (toolName === "kb.get_contract" || toolName === "kb.contract") return ["contract"];
  if (toolName === "kb.get_schema") return ["contract", "arch_node", "spec_item", "decision"];
  return undefined;
}

/** What a coding agent may read. Every row passes the search filter that hides sealed checks. */
export function createWorkerKnowledge(stateDb: ProjectStateDb, options: WorkerKnowledgeOptions = {}) {
  const search = bindKnowledgeSearch(stateDb);

  const read = (id: string, pagination: { offset: number; maxChars: number }): KnowledgeRecord | null => {
    const visible = search.searchByIdSubstring(id, { limit: 50 }).items.some((hit) => hit.id === id);
    if (!visible) return null;
    const row = stateDb.writer.all(
      "SELECT id, kind, version, title, text, fields, basis, feature FROM nodes WHERE id = ? AND status = 'active'",
      [id],
    )[0] as
      | {
          id: string;
          kind: string;
          version: number;
          title: string | null;
          text: string | null;
          fields: string | null;
          basis: string | null;
          feature: string | null;
        }
      | undefined;
    if (!row) return null;
    const fullText = row.text ?? "";
    const totalChars = fullText.length;
    const start = Math.min(pagination.offset, totalChars);
    const slice = fullText.slice(start, start + pagination.maxChars);
    const truncated = start + slice.length < totalChars;
    const nextOffset = truncated ? start + slice.length : null;
    const textValue = truncated
      ? `${slice}... [truncated at ${String(start + slice.length)}/${String(totalChars)} chars; pass offset=${String(nextOffset)} to read more]`
      : slice;
    const fields = safePublicFields(row.fields);
    const edgeRows = stateDb.writer.all(
      "SELECT src, type, dst FROM edges WHERE (src = ? OR dst = ?) AND valid_to_rev IS NULL LIMIT 24",
      [id, id],
    ) as Array<{ src: string; type: string; dst: string }>;
    const links: KnowledgeLink[] = [];
    for (const edge of edgeRows) {
      const targetId = edge.src === id ? edge.dst : edge.src;
      const targetVisible = search.searchByIdSubstring(targetId, { limit: 20 }).items.some((hit) => hit.id === targetId);
      if (!targetVisible) continue;
      links.push({
        type: edge.type,
        direction: edge.src === id ? "out" : "in",
        targetId,
      });
    }
    return {
      id: row.id,
      kind: row.kind,
      version: Number(row.version ?? 1),
      title: row.title ?? "",
      text: textValue,
      totalChars,
      offset: start,
      truncated,
      nextOffset,
      ...(row.basis ? { basis: row.basis } : {}),
      ...(row.feature ? { feature: row.feature } : {}),
      ...(fields !== undefined ? { fields } : {}),
      ...(links.length > 0 ? { links } : {}),
    };
  };

  const expandOneHop = (seedIds: readonly string[]): string[] => {
    const out: string[] = [];
    const seen = new Set(seedIds);
    for (const seedId of seedIds.slice(0, 3)) {
      const linked = stateDb.writer.all(
        "SELECT src, type, dst FROM edges WHERE (src = ? OR dst = ?) AND valid_to_rev IS NULL",
        [seedId, seedId],
      ) as Array<{ src: string; type: string; dst: string }>;
      for (const edge of linked) {
        if (!EXPANDABLE_EDGE_TYPES.has(edge.type)) continue;
        const other = edge.src === seedId ? edge.dst : edge.src;
        if (!seen.has(other)) {
          seen.add(other);
          out.push(other);
        }
      }
    }
    return out;
  };

  const find = (query: string, kinds?: readonly string[], feature?: string): string[] => {
    const searchFilter = {
      ...(kinds && kinds.length > 0 ? { kinds: [...kinds] } : {}),
      ...(feature ? { feature } : {}),
    };
    const exactAll = search.searchNodes({ query, limit: MAX_RECORDS, ...searchFilter }).items;
    if (exactAll.length > 0) return exactAll.map((hit) => hit.id);

    // Relax AND -> camelCase/kebab/snake-split weighted OR scoring across tokens.
    const score = new Map<string, number>();
    const terms = splitSearchTerms(query);
    for (const word of terms) {
      for (const hit of search.searchNodes({ query: word, limit: 20, ...searchFilter }).items) {
        const titleBoost = hit.title.toLowerCase().includes(word) ? 1.5 : 1;
        const explicitBoost = hit.basis === "explicit" ? 0.5 : 0;
        const kindBoost = hit.kind === "decision" || hit.kind === "contract" || hit.kind === "rule" ? 0.4 : 0;
        score.set(hit.id, (score.get(hit.id) ?? 0) + titleBoost + explicitBoost + kindBoost);
      }
    }
    if (score.size === 0 && feature) {
      // Retry without feature restriction in case the decision is project-wide (feature IS NULL).
      for (const word of terms) {
        for (const hit of search.searchNodes({ query: word, limit: 20, ...(kinds && kinds.length > 0 ? { kinds: [...kinds] } : {}) }).items) {
          score.set(hit.id, (score.get(hit.id) ?? 0) + 1);
        }
      }
    }
    return [...score].sort((a, b) => b[1] - a[1]).map(([id]) => id);
  };

  const listByKind = (kinds: readonly string[], feature?: string): string[] => {
    const placeholders = kinds.map(() => "?").join(", ");
    const sql = feature
      ? `SELECT id FROM nodes WHERE status = 'active' AND kind IN (${placeholders}) AND (feature = ? OR feature IS NULL) ORDER BY CASE WHEN basis = 'explicit' THEN 0 ELSE 1 END, nid ASC LIMIT ?`
      : `SELECT id FROM nodes WHERE status = 'active' AND kind IN (${placeholders}) ORDER BY CASE WHEN basis = 'explicit' THEN 0 ELSE 1 END, nid ASC LIMIT ?`;
    const bindings = feature ? [...kinds, feature, MAX_RECORDS] : [...kinds, MAX_RECORDS];
    const rows = stateDb.writer.all(sql, bindings) as Array<{ id: string }>;
    return rows.map((r) => r.id);
  };

  const logProvenance = (queryText: string, kinds: readonly string[] | undefined, feature: string | undefined, records: readonly KnowledgeRecord[]) => {
    if (!options.attemptId) return;
    try {
      const revRow = stateDb.writer.all("SELECT value FROM meta WHERE key = 'last_rev'", [])[0] as { value?: string } | undefined;
      const rev = Math.max(0, Number(revRow?.value ?? "0") || 0);
      search.recordSearchRead({
        attempt: options.attemptId,
        rev,
        query: {
          query: queryText,
          limit: MAX_RECORDS,
          ...(kinds && kinds.length > 0 ? { kinds: [...kinds] } : {}),
          ...(feature ? { feature } : {}),
        },
        items: records.map((r) => ({ id: r.id, version: r.version })),
      });
    } catch {
      // Best-effort provenance logging: synthetic unit tests without an attempts FK row should never fail KB lookup.
    }
  };

  return {
    lookup(input: WorkerKnowledgeLookupInput): KnowledgeRecord[] {
      const pagination = clampPagination(input.offset, input.maxChars);
      const kinds = resolveKindsForTool(input.toolName, input.kinds);
      const feature = input.feature?.trim() || undefined;
      const exactId = (input.id || "").trim() || (input.query || "").trim();

      if (exactId.length > 0) {
        const exact = read(exactId, pagination);
        if (exact) {
          const linked = stateDb.writer.all(
            "SELECT src, dst FROM edges WHERE (src = ? OR dst = ?) AND valid_to_rev IS NULL",
            [exact.id, exact.id],
          ) as Array<{ src: string; dst: string }>;
          const neighbours = [...new Set(linked.map((edge) => (edge.src === exact.id ? edge.dst : edge.src)))];
          const records = [
            exact,
            ...neighbours.map((nid) => read(nid, pagination)).filter((record): record is KnowledgeRecord => record !== null),
          ].slice(0, MAX_RECORDS);
          logProvenance(exactId, kinds, feature, records);
          return records;
        }
      }

      const query = (input.query || input.id || "").trim();
      if (query.length === 0) {
        if (kinds && kinds.length > 0 && input.toolName && input.toolName !== "kb.search") {
          const seeded = listByKind(kinds, feature);
          const records = seeded
            .map((nid) => read(nid, pagination))
            .filter((record): record is KnowledgeRecord => record !== null)
            .slice(0, MAX_RECORDS);
          logProvenance(input.toolName, kinds, feature, records);
          return records;
        }
        return [];
      }

      const primaryIds = find(query, kinds, feature);
      const expandedIds = primaryIds.length > 0 ? [...primaryIds, ...expandOneHop(primaryIds)] : [];
      const uniqueIds = [...new Set(expandedIds)];
      const records = uniqueIds
        .map((nid) => read(nid, pagination))
        .filter((record): record is KnowledgeRecord => record !== null)
        .slice(0, MAX_RECORDS);
      logProvenance(query, kinds, feature, records);
      return records;
    },
  };
}

export type AssumptionImpact = "low" | "medium" | "high";

export interface AssumptionLedgerEntry {
  readonly id: string;
  readonly taskId: string;
  readonly attemptId: string | null;
  readonly feature: string | null;
  readonly topic: string;
  readonly assumption: string;
  readonly impact: AssumptionImpact;
  readonly status: "open" | "accepted" | "overridden" | "escalated";
  readonly kbQuery: string | null;
  readonly relatedIds: readonly string[];
  readonly createdAt: number;
}

export type RecordAssumptionResult =
  | {
      readonly ok: true;
      readonly code: "ASSUMPTION_RECORDED";
      readonly assumptionId: string;
      readonly impact: "low" | "medium";
      readonly message: string;
    }
  | {
      readonly ok: false;
      readonly code: "AUTHORITATIVE_RECORD_EXISTS";
      readonly records: readonly KnowledgeRecord[];
      readonly message: string;
    }
  | {
      readonly ok: false;
      readonly code: "HIGH_IMPACT_REQUIRES_ESCALATION";
      readonly assumptionId: string;
      readonly message: string;
    };

function hasAssumptionsTable(stateDb: ProjectStateDb): boolean {
  const row = stateDb.writer.all(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'assumptions'",
    [],
  )[0] as { name?: string } | undefined;
  return row?.name === "assumptions";
}

function normalizeImpact(raw: string): AssumptionImpact {
  const lower = raw.trim().toLowerCase();
  if (lower === "low" || lower === "medium" || lower === "high") return lower;
  return "medium";
}

function recordMatchesTopicStrongly(record: KnowledgeRecord, queryTerms: readonly string[]): boolean {
  if (queryTerms.length === 0) return false;
  const haystack = `${record.id} ${record.title} ${record.text} ${JSON.stringify(record.fields ?? {})}`.toLowerCase();
  let hits = 0;
  for (const term of queryTerms) {
    if (haystack.includes(term)) hits += 1;
  }
  if (queryTerms.length === 1) return hits === 1 && (record.basis === "explicit" || record.title.toLowerCase().includes(queryTerms[0]!));
  return hits >= 2 || (hits >= 1 && record.basis === "explicit" && record.title.toLowerCase().includes(queryTerms[0]!));
}

/**
 * 3-Tier Assumption Governance (W1.1):
 * - Tier 1: Reject with AUTHORITATIVE_RECORD_EXISTS if a settled decision/rule/contract already answers the topic.
 * - Tier 3: Reject high-impact assumptions with HIGH_IMPACT_REQUIRES_ESCALATION and file an owner inbox question.
 * - Tier 2: Persist low/medium assumptions into the `assumptions` ledger table so the Spec Critic and UI can inspect them.
 */
export function recordWorkerAssumption(
  stateDb: ProjectStateDb,
  input: {
    readonly taskId: string;
    readonly attemptId?: string;
    readonly feature?: string;
    readonly topic: string;
    readonly assumption: string;
    readonly impact: string;
    readonly kbQuery?: string | null;
    readonly now: number;
  },
): RecordAssumptionResult {
  const topic = input.topic.trim() || "unspecified";
  const assumption = input.assumption.trim();
  const impact = normalizeImpact(input.impact);
  const kbQuery = (input.kbQuery ?? "").trim() || topic;

  // Tier 1: Search authoritative records before accepting ANY assumption.
  const knowledge = createWorkerKnowledge(stateDb, { attemptId: input.attemptId, defaultFeature: input.feature });
  const candidates = knowledge.lookup({
    query: `${topic} ${kbQuery}`,
    kinds: ["decision", "rule", "contract"],
    feature: input.feature,
  });
  const queryTerms = splitSearchTerms(`${topic} ${kbQuery}`);
  const authoritative = candidates.filter(
    (rec) => (rec.kind === "decision" || rec.kind === "rule" || rec.kind === "contract") && recordMatchesTopicStrongly(rec, queryTerms),
  );
  if (authoritative.length > 0) {
    return {
      ok: false,
      code: "AUTHORITATIVE_RECORD_EXISTS",
      records: authoritative.slice(0, 4),
      message: `Cannot assume "${topic}": authoritative project record(s) already decide this (${authoritative
        .slice(0, 4)
        .map((r) => `${r.id}: ${r.title}`)
        .join("; ")}). Implement the recorded requirement instead.`,
    };
  }

  const assumptionId = `asm-${input.taskId}-${input.now}-${crypto.randomBytes(3).toString("hex")}`;

  // Tier 3: High-impact assumptions are never silently accepted.
  if (impact === "high") {
    if (hasAssumptionsTable(stateDb)) {
      stateDb.writer
        .prepare(
          `INSERT INTO assumptions(id, task_id, attempt_id, feature, topic, assumption, impact, status, kb_query, related_ids, created_at)
           VALUES (?, ?, ?, ?, ?, ?, 'high', 'escalated', ?, '[]', ?)`,
        )
        .run([
          assumptionId,
          input.taskId,
          input.attemptId ?? null,
          input.feature ?? null,
          topic,
          assumption,
          kbQuery,
          input.now,
        ]);
    }
    fileWorkerNote(stateDb, {
      taskId: input.taskId,
      subject: `High-impact decision needed: ${topic}`,
      detail: `Proposed assumption rejected (high impact): ${assumption}`,
      now: input.now,
    });
    return {
      ok: false,
      code: "HIGH_IMPACT_REQUIRES_ESCALATION",
      assumptionId,
      message: `High-impact assumption "${topic}" was rejected and logged for owner escalation. Do not guess high-impact product, security, auth, billing, or data-loss behavior; call harness.ask_owner or harness.flag_blocked.`,
    };
  }

  // Tier 2: Persist low/medium assumption to ledger.
  if (hasAssumptionsTable(stateDb)) {
    stateDb.writer
      .prepare(
        `INSERT INTO assumptions(id, task_id, attempt_id, feature, topic, assumption, impact, status, kb_query, related_ids, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?)`,
      )
      .run([
        assumptionId,
        input.taskId,
        input.attemptId ?? null,
        input.feature ?? null,
        topic,
        assumption,
        impact,
        kbQuery,
        JSON.stringify(candidates.slice(0, 4).map((c) => c.id)),
        input.now,
      ]);
  }
  return {
    ok: true,
    code: "ASSUMPTION_RECORDED",
    assumptionId,
    impact,
    message: `Recorded ${impact}-impact assumption ${assumptionId} for "${topic}". It will be audited at feature review and shown to the owner.`,
  };
}

export function listProjectAssumptions(stateDb: ProjectStateDb, limit = 100): AssumptionLedgerEntry[] {
  if (!hasAssumptionsTable(stateDb)) return [];
  const rows = stateDb.writer.all(
    `SELECT id, task_id, attempt_id, feature, topic, assumption, impact, status, kb_query, related_ids, created_at
       FROM assumptions
      ORDER BY created_at DESC
      LIMIT ?`,
    [Math.max(1, Math.min(500, limit))],
  ) as Array<{
    id: string;
    task_id: string;
    attempt_id: string | null;
    feature: string | null;
    topic: string;
    assumption: string;
    impact: AssumptionImpact;
    status: "open" | "accepted" | "overridden" | "escalated";
    kb_query: string | null;
    related_ids: string;
    created_at: number;
  }>;
  return rows.map((row) => {
    let relatedIds: string[] = [];
    try {
      const parsed = JSON.parse(row.related_ids) as unknown;
      if (Array.isArray(parsed)) relatedIds = parsed.filter((x): x is string => typeof x === "string");
    } catch {
      relatedIds = [];
    }
    return {
      id: row.id,
      taskId: row.task_id,
      attemptId: row.attempt_id,
      feature: row.feature,
      topic: row.topic,
      assumption: row.assumption,
      impact: row.impact,
      status: row.status,
      kbQuery: row.kb_query,
      relatedIds,
      createdAt: Number(row.created_at),
    };
  });
}

export const VALID_NPM_PACKAGE = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;

export function recordDependencyRequest(
  stateDb: ProjectStateDb,
  input: {
    readonly taskId: string;
    readonly packageName: string;
    readonly version?: string | null;
    readonly reason: string;
    readonly dev?: boolean;
    readonly now: number;
  },
): { readonly ok: boolean; readonly message: string; readonly filed: boolean } {
  const pkg = input.packageName.trim();
  if (!VALID_NPM_PACKAGE.test(pkg)) {
    return {
      ok: false,
      filed: false,
      message: `Invalid npm package name "${pkg}". Provide a valid package name (e.g. "zod" or "@radix-ui/react-dialog").`,
    };
  }
  const spec = input.version?.trim() ? `${pkg}@${input.version.trim()}` : pkg;
  const filed = fileWorkerNote(stateDb, {
    taskId: input.taskId,
    subject: `Dependency request: ${spec}${input.dev ? " (dev)" : ""}`,
    detail: JSON.stringify({
      kind: "dependency_request",
      packageName: pkg,
      version: input.version?.trim() || null,
      dev: input.dev === true,
      reason: input.reason.trim(),
    }),
    now: input.now,
  });
  return {
    ok: true,
    filed,
    message: filed
      ? `Dependency request for ${spec} recorded for the owner: packages cannot be installed in this project yet. Do not run npm/pnpm install in this worktree; either use already-installed packages/Node built-ins or call harness.flag_blocked if the task cannot proceed without ${pkg}.`
      : `Dependency request for ${spec} was already recorded. Use already-installed packages/Node built-ins or call harness.flag_blocked if blocked.`,
  };
}

/** Most questions and complaints one task may put in the owner's inbox. */
export const MAX_NOTES_PER_TASK = 5;

/**
 * Puts an agent's question or complaint where the owner will see it. The same text is filed once however many agents
 * raise it, and one task cannot flood the inbox. Returns false when nothing new was filed.
 */
export function fileWorkerNote(
  stateDb: ProjectStateDb,
  note: { taskId: string; subject: string; detail: string; now: number },
): boolean {
  const subject = note.subject.slice(0, 200);
  const known = stateDb.writer.all(
    `SELECT (SELECT COUNT(*) FROM inbox_items WHERE status = 'open' AND lower(subject) = lower(?)) AS same,
            (SELECT COUNT(*) FROM inbox_items WHERE kind = 'question' AND json_extract(payload, '$.taskId') = ?) AS mine`,
    [subject, note.taskId],
  )[0] as { same: number; mine: number };
  if (known.same > 0 || known.mine >= MAX_NOTES_PER_TASK) return false;
  const id = `inbox-${note.taskId}-${note.now}-${Math.random().toString(36).slice(2, 8)}`;
  stateDb.writer
    .prepare(
      `INSERT INTO inbox_items(id, kind, subject, owner_role, priority, status, payload, created_at)
       VALUES (?, 'question', ?, 'developer', 80, 'open', ?, ?)`,
    )
    .run([id, subject, JSON.stringify({ taskId: note.taskId, detail: note.detail }), note.now]);
  return true;
}
