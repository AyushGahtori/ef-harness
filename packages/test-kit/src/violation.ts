// The error a fast test gets when it tries to start a process. Kept apart from fast-guard.ts, which installs the guard
// when imported: the index exports this module, so importing the kit never turns the guard on (system tests need spawns).
/** Every child_process function that starts a process. */
export const GUARDED_SPAWN_FUNCTIONS = ["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork"] as const;

export class FastTierViolation extends Error {
  constructor(
    readonly file: string,
    readonly blocked: string,
  ) {
    super(
      `FastTierViolation: "${file}" started a process (child_process.${blocked}). Use test-kit fakes or rename to *.system.test.ts`,
    );
    this.name = "FastTierViolation";
  }
}
