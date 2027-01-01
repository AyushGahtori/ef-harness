/** product-plan@1: what the first version is, and why (docs/plans/PRODUCT-PLAN-STAGE.md). Keys are the model's own. */

export type CapabilityPriority = "must" | "should" | "later" | "no";

export interface ProductActor {
  readonly name: string;
  readonly wants: string;
  readonly signs_in: boolean;
}

export interface ProductPattern {
  readonly pattern: string;
  readonly mistake: string;
  readonly use: "now" | "later" | "no";
  readonly reason: string;
  /** `general_knowledge`, or the id of a fetched source. */
  readonly source: string;
}

export interface ProductCapability {
  readonly id: string;
  readonly title: string;
  readonly actor: string;
  readonly story: string;
  readonly priority: CapabilityPriority;
  readonly reason: string;
  /** Decision ids, or `proposed`. */
  readonly basis: readonly string[];
  /** The page of a looked-up fact that shaped this capability. */
  readonly source?: string;
  readonly acceptance: readonly { readonly given: string; readonly when: string; readonly then: string }[];
  readonly failure_cases: readonly { readonly goes_wrong: string; readonly sees: string }[];
}

export interface ProductPermission {
  readonly actor: string;
  /** The capabilities this permission is for; empty for a general one, such as something forbidden. */
  readonly capability: readonly string[];
  readonly action: string;
  readonly object: string;
  readonly allowed: boolean;
  /** Whose things this touches, as the model says it; anything else counts as `others`. */
  readonly reaches?: "own" | "shared_view" | "shared_change" | "others";
  readonly basis: readonly string[];
}

export interface ProductLifecycle {
  readonly thing: string;
  /** The first state is where a new one starts. */
  readonly states: readonly string[];
  readonly moves: readonly { readonly from: string; readonly to: string; readonly actor: string }[];
  readonly basis: readonly string[];
}

export interface ProductRule {
  readonly id: string;
  readonly text: string;
  /** "leaving_out": kept by building nothing. Without it the rule is built. */
  readonly holds_by?: "leaving_out";
  readonly basis: readonly string[];
  /** Written by EF: removed before it is written again, and never given to the model as the owner's rule. */
  readonly by_code?: true;
}

export interface ProductPlan {
  readonly problem: string;
  readonly success: string;
  /** Said only when nothing is `later` or `no`: why nothing was left out. */
  readonly nothing_left_out: string;
  readonly actors: readonly ProductActor[];
  readonly patterns: readonly ProductPattern[];
  readonly capabilities: readonly ProductCapability[];
  readonly permissions: readonly ProductPermission[];
  readonly lifecycles: readonly ProductLifecycle[];
  readonly rules: readonly ProductRule[];
  /** `offers`: the capability of version 1 that lets the owner do what the assumption says they can. */
  readonly assumptions: readonly { readonly text: string; readonly why: string; readonly if_wrong: string; readonly offers?: string; readonly by_code?: true }[];
  /** The actors who manage what others use or entered; empty only with `nobody_manages`. */
  readonly managed_by?: readonly string[];
  readonly nobody_manages?: string;
  /**
   * Pages the owner wants open: the actor ("all" for every page) and the owner's exact words. `confirmed` is set by code
   * alone, from a second question to the model about that sentence and what the owner wrote after it; `checked`
   * names those words, so the question is asked again only when there are new ones.
   */
  readonly access?: readonly { readonly actor: string; readonly open_by: string; readonly confirmed?: boolean; readonly checked?: string }[];
  /** What a change takes out of the plan before: the item's id (a lifecycle's thing) and the decision that does it. */
  readonly removed?: readonly { readonly id: string; readonly by: string }[] | undefined;
  /** The one person who uses it opens it on another device too (a phone at the shelf), so the Wi-Fi reaches it. */
  readonly own_devices?: boolean;
  readonly runs_on?: "local_machine" | "managed_host" | "own_servers";
  readonly settled_conflicts: readonly { readonly inputs: readonly string[]; readonly winner: string; readonly reason: string }[];
}

/** One input the plan must respect: a settled answer or a change the owner asked for. */
export interface ProductDecision {
  readonly id: string;
  readonly title: string;
  readonly value: string;
  readonly basis: string;
}

/** A fact from the web: its page was among the results of the provider's search, or of Wikipedia's where the provider has none. The quote is empty unless the provider cited those words. */
export interface ResearchFact {
  readonly claim: string;
  readonly url: string;
  readonly quote: string;
}

/** Why the web look-up gave no fact. */
export type NoSourceReason = "off" | "no_search" | "offline" | "unknown_kind" | "failed" | "nothing";

/** What is kept in the project: the plan, what is still wrong with it, and the titles of the answers it cites. */
export interface ProductPlanRecord {
  /** Facts looked up on the web; absent or empty when no source was looked up. */
  readonly research?: readonly ResearchFact[];
  readonly noSource?: NoSourceReason;
  /** False for an app without screens (command line, API only): nothing is said about opening it. */
  readonly screens?: boolean;
  readonly plan: ProductPlan;
  readonly problems: readonly string[];
  readonly sources: Readonly<Record<string, string>>;
  /** Titles of version 1 wishes and rules that no planned task says it delivers. */
  readonly unbuilt?: readonly string[];
}
