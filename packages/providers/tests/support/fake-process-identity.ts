// Fast tests must not start PowerShell to read a process start time (the db state DB does that once per process).
// Each pid gets a stable fake start time instead. See db/src/state-db/process-identity.ts (test seam).
import { setProcessStartTimeReaderForTests } from "@ef-harness/db";

export function useFakeProcessIdentity(): void {
  setProcessStartTimeReaderForTests((pid) => `fake-start-${pid}`);
}
