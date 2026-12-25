/**
 * The finished plan as the consistency checks read it: the structured parts, not the rendered pages. `documents` is for
 * the few things only the pages show (inner names, a table that says "not recorded").
 */
import type { JourneyStep } from "../feature-plan/journey-steps.js";
import type { ProductPlan } from "../product-plan/types.js";

export interface PlanCheck {
  readonly id: string;
  readonly kind: string;
  readonly entryPoint: string;
  readonly input: string;
  readonly expected: string;
  readonly assertion: string;
}

export interface PlanTaskDetail {
  readonly steps: readonly { readonly file: string; readonly title: string; readonly detail: string }[];
  readonly edgeCases: readonly { readonly case: string; readonly handling: string }[];
  readonly invariants: readonly { readonly name: string; readonly rule: string }[];
  readonly exports: readonly { readonly name: string; readonly signature: string }[];
  readonly acceptance: string;
}

export interface PlanTask {
  readonly id: string;
  /** `phase0` and `completion` tasks are written by EF's own code, so no model repair can change them. */
  readonly type: string;
  readonly featureId: string;
  readonly wave: number;
  readonly goal: string;
  readonly dependsOn: readonly string[];
  readonly writeScope: readonly string[];
  readonly contractIds: readonly string[];
  readonly exports: readonly string[];
  readonly consumes: readonly { readonly feature: string; readonly export: string }[];
  readonly delivers: readonly string[];
  readonly behaviors: readonly string[];
  readonly checks: readonly PlanCheck[];
  readonly detail?: PlanTaskDetail;
}

export interface PlanContract {
  readonly id: string;
  readonly producer: string;
  readonly consumers: readonly string[];
  readonly method: string;
  readonly route: string;
  readonly text: string;
  readonly requestType: string;
  readonly responseType: string;
  readonly statuses: readonly { readonly code: number; readonly when: string }[];
}

export interface PlanFeature {
  readonly id: string;
  readonly journey: readonly JourneyStep[];
  readonly proves?: readonly string[];
  readonly journeyCheck?: PlanCheck;
}

export interface ConsistencyPlan {
  readonly product?: ProductPlan;
  readonly features: readonly PlanFeature[];
  readonly tasks: readonly PlanTask[];
  readonly contracts: readonly PlanContract[];
  readonly screens: readonly { readonly route: string; readonly owner: string; readonly signedIn: boolean; readonly calls: readonly string[] }[];
  readonly entities: readonly { readonly table: string; readonly columns: readonly string[] }[];
  readonly risks: readonly { readonly id: string; readonly text: string; readonly mitigation: string; readonly owner: string }[];
  readonly flows: readonly { readonly title: string; readonly failureModes: readonly string[] }[];
  readonly stack: readonly string[];
  /** The rules every task is told, such as the form of a route handler. */
  readonly sharedRules: readonly string[];
  readonly decisions: readonly { readonly id: string; readonly title: string; readonly value: string }[];
  /** How the app is run and reached, in the design's words. */
  readonly operations: string;
  /** The design's open questions, each with what is done until the owner answers. */
  readonly openQuestions?: readonly { readonly question: string; readonly default: string }[];
  readonly documents: readonly { readonly name: string; readonly text: string }[];
}

export type CheckLetter = "a" | "b" | "c" | "d" | "e" | "f" | "g" | "h" | "i" | "j" | "k" | "l" | "m" | "n" | "o";

/** Where the fault has to be put right. Only `feature` and `design` have a model that can repair them. */
export type Part =
  | { readonly kind: "feature"; readonly featureId: string; readonly taskId: string }
  | { readonly kind: "design" }
  | { readonly kind: "product" }
  | { readonly kind: "ef" };

export interface Finding {
  readonly check: CheckLetter;
  /** `block`: trusted enough to start a repair. `warn`: may be a false alarm, or nothing can repair it. */
  readonly trust: "block" | "warn";
  readonly place: string;
  /** Both sides of the contradiction, in plain words. */
  readonly sides: readonly [string, string];
  /** One sentence for the owner, with none of EF's own names. */
  readonly plain: string;
  /** Which part must change, and how. */
  readonly change: string;
  readonly part: Part;
}
