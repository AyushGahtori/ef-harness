import { type ArchitectureViolation, type MissingKeyCode, type SystemSkeleton, violation } from "./types.js";

/** The WP14 keys a new plan must carry. The key names are the architect's JSON keys. */
export type ArchitectKey = "product" | "quality_targets" | "screens" | "operations" | "open_questions";

export interface MissingKey {
  readonly key: ArchitectKey;
  readonly code: MissingKeyCode;
  readonly label: string;
}

/**
 * Keys the architect left out of a skeleton, or left empty. Old drafts parse without them, so this is
 * checked on the synthesizer path only: a missing key is repairable, and a run is never failed on it.
 */
export function missingKeys(skeleton: SystemSkeleton): MissingKey[] {
  const missing: MissingKey[] = [];
  if (skeleton.product === undefined || skeleton.product.non_goals.length === 0) {
    missing.push({ key: "product", code: "missing_product", label: "product brief (problem, users and non-goals)" });
  }
  if (skeleton.quality_targets === undefined || skeleton.quality_targets.length === 0) {
    missing.push({ key: "quality_targets", code: "missing_quality_targets", label: "quality targets" });
  }
  if (skeleton.screens === undefined || skeleton.screens.length === 0) {
    missing.push({ key: "screens", code: "missing_screens", label: "screens" });
  }
  if (skeleton.operations === undefined || skeleton.operations.environments.length === 0) {
    missing.push({ key: "operations", code: "missing_operations", label: "operations (environments, deploy, logging, backup, rollback)" });
  }
  if (skeleton.open_questions === undefined || skeleton.open_questions.length === 0) {
    missing.push({ key: "open_questions", code: "missing_open_questions", label: "open questions" });
  }
  return missing;
}

/** Repairable violations for the WP14 keys, plus every screen `calls` entry that is not a contract id. */
export function skeletonKeyViolations(skeleton: SystemSkeleton): ArchitectureViolation[] {
  const missing = missingKeys(skeleton).map((item) =>
    violation(item.code, `The ${item.label} are missing; add them to the skeleton.`, [item.key]),
  );
  const contractIds = new Set(skeleton.contracts.map((contract) => contract.id));
  const calls = (skeleton.screens ?? []).flatMap((screen) =>
    screen.calls
      .filter((call) => !contractIds.has(call))
      .map((call) =>
        violation("screen_call_unresolved", `Screen ${screen.route} calls ${call}, which is not a contract id; name a contract the screen really uses.`, [
          screen.route,
          call,
        ]),
      ),
  );
  return [...missing, ...calls, ...accountViolations(skeleton)];
}

const SIGN_IN_PAGE = /^\/(?:[\w-]+\/)?(?:log-?in|sign-?in)$/i;
const MAKES_ACCOUNT = /sign-?up|register|set-?up|invit|first (?:visit|start|run)|(?:creat|set|choos)\w* (?:\w+ ){0,3}(?:account|password)/i;

/** A password page nobody can ever get past: no screen, endpoint or setting says how the first account comes to exist. */
function accountViolations(skeleton: SystemSkeleton): ArchitectureViolation[] {
  const page = (skeleton.screens ?? []).find((screen) => SIGN_IN_PAGE.test(screen.route));
  if (page === undefined || !/password/i.test(JSON.stringify([skeleton.auth, page]))) return [];
  const made = MAKES_ACCOUNT.test(JSON.stringify([skeleton.screens, skeleton.contracts, skeleton.routes]));
  if (made || skeleton.env_manifest.some((item) => /PASSWORD/i.test(item.name))) return [];
  return [
    violation(
      "account_never_created",
      `${page.route} asks for a password, but nothing creates the first account, so nobody can ever sign in. Add the way it comes to exist: a sign-up screen with its contract, or for a single owner a set-up screen and contract that set the password on the first visit and refuse once one exists.`,
      [page.route],
    ),
  ];
}

/** True for the codes a run is never failed on: the architect may still omit them after repair. */
export function isSoftKeyCode(code: string): boolean {
  return code === "account_never_created" || code === "missing_product" || code === "missing_quality_targets" || code === "missing_screens" || code === "missing_operations" || code === "missing_open_questions";
}
