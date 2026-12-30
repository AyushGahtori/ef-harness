import { bindKnowledgeSearch, type ProjectStateDb } from "@ef-harness/db";

type Params = { type: "object"; properties: Record<string, unknown>; required?: string[] };
const text = (description: string) => ({ type: "string", description });
const params = (properties: Record<string, unknown>, required: string[] = []): Params => ({
  type: "object",
  properties,
  ...(required.length > 0 ? { required } : {}),
});

const lookup = params({ query: text("Words to search for, in your own wording."), id: text("Exact record id, if known.") });

/** Schema and description for the harness and knowledge tools. A model cannot call a tool it has no parameters for. */
export function harnessToolSpec(name: string): { description: string; parameters: Params } | null {
  if (name === "kb.search") return { description: "Search the project's requirements, contracts and rules.", parameters: lookup };
  if (name.startsWith("kb.")) return { description: "Read a project record and what it links to, by id or words.", parameters: lookup };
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

export interface KnowledgeRecord {
  readonly id: string;
  readonly kind: string;
  readonly title: string;
  readonly text: string;
  readonly fields?: Record<string, unknown>;
}

const MAX_RECORDS = 8;
const MAX_TEXT = 4_000;
const MAX_FIELDS_CHARS = 2_400;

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

/** What a coding agent may read. Every row passes the search filter that hides sealed checks. */
export function createWorkerKnowledge(stateDb: ProjectStateDb) {
  const search = bindKnowledgeSearch(stateDb);

  const read = (id: string): KnowledgeRecord | null => {
    const visible = search.searchByIdSubstring(id, { limit: 50 }).items.some((hit) => hit.id === id);
    if (!visible) return null;
    const row = stateDb.writer.all("SELECT id, kind, title, text, fields FROM nodes WHERE id = ?", [id])[0] as
      | { id: string; kind: string; title: string | null; text: string | null; fields: string | null }
      | undefined;
    if (!row) return null;
    const fullText = row.text ?? "";
    const text =
      fullText.length > MAX_TEXT
        ? `${fullText.slice(0, MAX_TEXT)}... [truncated, total ${String(fullText.length)} chars]`
        : fullText;
    const fields = safePublicFields(row.fields);
    return {
      id: row.id,
      kind: row.kind,
      title: row.title ?? "",
      text,
      ...(fields !== undefined ? { fields } : {}),
    };
  };

  const find = (query: string): string[] => {
    const all = search.searchNodes({ query, limit: MAX_RECORDS }).items.map((hit) => hit.id);
    if (all.length > 0) return all;
    // The search wants every word. An agent rarely uses the record's exact wording, so fall back to ranking by how many
    // words match.
    const score = new Map<string, number>();
    const words = new Set(query.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []);
    for (const word of words) {
      for (const hit of search.searchNodes({ query: word, limit: 20 }).items) score.set(hit.id, (score.get(hit.id) ?? 0) + 1);
    }
    return [...score].sort((a, b) => b[1] - a[1]).map(([id]) => id);
  };

  return {
    lookup(input: { id?: string; query?: string }): KnowledgeRecord[] {
      const exact = read(input.id || input.query || "");
      if (exact) {
        const linked = stateDb.writer.all("SELECT src, dst FROM edges WHERE src = ? OR dst = ?", [exact.id, exact.id]) as Array<{
          src: string;
          dst: string;
        }>;
        const neighbours = [...new Set(linked.map((edge) => (edge.src === exact.id ? edge.dst : edge.src)))];
        return [exact, ...neighbours.map(read).filter((record): record is KnowledgeRecord => record !== null)].slice(0, MAX_RECORDS);
      }
      const query = input.query || input.id || "";
      return find(query)
        .map(read)
        .filter((record): record is KnowledgeRecord => record !== null)
        .slice(0, MAX_RECORDS);
    },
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
