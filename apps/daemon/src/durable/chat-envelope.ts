import type { ActiveProjectRuntime } from "../project/project-runtime.js";

/** Something the person has to decide, in the same shape in every phase. */
export interface ChatApproval {
  readonly kind: "plan_start" | "build_resume" | "inbox";
  readonly id: string;
  readonly label: string;
}

/**
 * What every `chat.send` returns, whichever phase answered it: `{reply, questionCard?, approvals?[], phase}`
 * plus the id of the assistant turn that holds the reply. The old per-phase fields stay beside it so the
 * renderer keeps working.
 */
export interface ChatEnvelope {
  readonly reply: string | null;
  readonly questionCard: unknown;
  readonly approvals: readonly ChatApproval[];
  readonly phase: string;
  readonly turnId: string | null;
}

export interface ResumeFromOffset {
  readonly turnId: string;
  readonly offset: number;
}

export function parseResumeFrom(params: Record<string, unknown>): ResumeFromOffset | null {
  const raw = params.resumeFrom;
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  if (typeof record.turnId !== "string" || record.turnId.trim().length === 0) return null;
  if (typeof record.offset !== "number" || !Number.isInteger(record.offset) || record.offset < 0) return null;
  return { turnId: record.turnId.trim(), offset: record.offset };
}

export function applyResumeOffset<T>(result: T, resumeFrom: ResumeFromOffset | null): T {
  if (!resumeFrom || !result || typeof result !== "object") return result;
  const record = result as Record<string, unknown>;
  const turnId = typeof record.turnId === "string" ? record.turnId : null;
  if (turnId !== null && turnId !== resumeFrom.turnId) return result;
  if (typeof record.reply !== "string") return result;
  const safeOffset = Math.max(0, Math.min(resumeFrom.offset, record.reply.length));
  const remainder = record.reply.slice(safeOffset);
  return {
    ...record,
    reply: remainder,
    resumedFromOffset: safeOffset,
    fullLength: record.reply.length,
  } as T;
}

export function deriveApprovals(input: {
  readonly runtime: ActiveProjectRuntime;
  readonly planApproved: boolean;
  readonly blockedUntilResume: boolean;
}): ChatApproval[] {
  const approvals: ChatApproval[] = [];
  const { runtime } = input;
  if (runtime.phase === "plan_preview" && !input.planApproved) {
    approvals.push({
      kind: "plan_start",
      id: "plan.approveStart",
      label: "The plan is ready. Review it, then press Start build.",
    });
  }
  if (input.blockedUntilResume) {
    approvals.push({
      kind: "build_resume",
      id: "build.resume",
      label: "A build was interrupted. Choose Resume, Review or Stop.",
    });
  }
  try {
    const rows = runtime.stateDb.writer.all(
      "SELECT id, kind, subject FROM inbox_items WHERE status = 'open' ORDER BY created_at DESC LIMIT 20",
    ) as { id: string; kind: string; subject: string | null }[];
    for (const row of rows) {
      approvals.push({
        kind: "inbox",
        id: row.id,
        label: row.subject && row.subject.length > 0 ? row.subject : `Open ${row.kind} item`,
      });
    }
  } catch {
    // An older database without the inbox table simply has nothing to approve.
  }
  return approvals;
}
