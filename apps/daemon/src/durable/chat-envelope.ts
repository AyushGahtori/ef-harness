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
