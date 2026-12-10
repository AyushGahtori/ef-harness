/**
 * View model for the shell-ask cards: what each card says, which buttons it has, and the RPC input a click sends.
 * Pure, so the card can be tested without rendering it.
 */

export interface PermissionCardInput {
  readonly attemptId: string;
  readonly taskId: string;
  readonly requestId: string;
  readonly tool: string;
  readonly detail: string | null;
}

export type PermissionDecision = "allow" | "deny";

export interface PermissionCardRow {
  readonly requestId: string;
  readonly title: string;
  readonly command: string;
  readonly buttons: readonly { readonly decision: PermissionDecision; readonly label: string }[];
}

const rec = (value: unknown): Record<string, unknown> => (value && typeof value === "object" ? (value as Record<string, unknown>) : {});

/** Reads the `permissionCards` event payload; anything malformed is dropped, not shown. */
export function readPermissionCards(value: unknown): PermissionCardInput[] {
  const cards = Array.isArray(rec(value).cards) ? (rec(value).cards as unknown[]) : [];
  return cards.flatMap((card) => {
    const record = rec(card);
    if (typeof record.attemptId !== "string" || typeof record.requestId !== "string") return [];
    return [
      {
        attemptId: record.attemptId,
        taskId: typeof record.taskId === "string" ? record.taskId : "",
        requestId: record.requestId,
        tool: typeof record.tool === "string" ? record.tool : "a command",
        detail: typeof record.detail === "string" && record.detail.length > 0 ? record.detail : null,
      },
    ];
  });
}

export function permissionCardRow(card: PermissionCardInput): PermissionCardRow {
  return {
    requestId: card.requestId,
    title: `The build wants to run ${card.tool}`,
    command: card.detail ?? "(the command was not shown)",
    buttons: [
      { decision: "allow", label: "Allow once" },
      { decision: "deny", label: "Deny" },
    ],
  };
}

/** The `build.permissionAnswer` input a button click sends. */
export function permissionAnswerInput(card: PermissionCardInput, decision: PermissionDecision): { attemptId: string; requestId: string; decision: PermissionDecision } {
  return { attemptId: card.attemptId, requestId: card.requestId, decision };
}
