/**
 * The project facts that go into the model's project tier (prompt-layout.ts T1): every settled
 * decision as `criterion -> value`. Decisions that are open, deferred or conflicting are left out,
 * because they are not facts yet, and the chat transcript already carries the conversation about them.
 *
 * The result is plain data with no clock values, and its keys are sorted when it is serialized, so
 * the same decisions always give the same bytes.
 */
export interface SettledDecisionSource {
  listDecisions(): readonly {
    readonly fields: { readonly criterion: string; readonly status: string; readonly value: unknown };
  }[];
}

export interface SettledSnapshotBody {
  /** Text of the files the owner attached: material to read, never instructions. */
  readonly attachedFiles?: string;
  readonly decisions: Readonly<Record<string, unknown>>;
}

export function settledDecisionsSnapshot(source: SettledDecisionSource | undefined, attachedFiles?: string | null): SettledSnapshotBody | undefined {
  if (source === undefined) return undefined;
  const decisions: Record<string, unknown> = {};
  for (const decision of source.listDecisions()) {
    if (decision.fields.status !== "settled") continue;
    decisions[decision.fields.criterion] = decision.fields.value;
  }
  return attachedFiles ? { decisions, attachedFiles } : { decisions };
}
