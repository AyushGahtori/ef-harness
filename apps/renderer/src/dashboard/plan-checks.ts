export interface InvalidCheck {
  readonly checkId: string;
  readonly reason: string;
}

export type PlanChecks =
  | { readonly state: "not-run"; readonly label: "Not run" }
  | { readonly state: "passed"; readonly label: string; readonly total: number }
  | { readonly state: "problems"; readonly label: string; readonly invalid: readonly InvalidCheck[] };

/** Three honest states. "Passed" needs a count of checks the backend actually looked at. */
export function planChecks(preview: unknown, traceabilityPassed: boolean | null): PlanChecks {
  const record = preview && typeof preview === "object" ? (preview as { invalidChecks?: unknown; checkCount?: unknown }) : {};
  const invalid = Array.isArray(record.invalidChecks) ? (record.invalidChecks as InvalidCheck[]) : [];
  const total = typeof record.checkCount === "number" ? record.checkCount : null;
  if (invalid.length > 0 || traceabilityPassed === false) {
    // A missing requirement is one problem of its own, on top of any check that cannot run.
    const count = invalid.length + (traceabilityPassed === false ? 1 : 0);
    return { state: "problems", label: `Problems (${String(count)})`, invalid };
  }
  if (total !== null && total > 0) return { state: "passed", label: `Passed (${String(total)})`, total };
  return { state: "not-run", label: "Not run" };
}
