export const BROWNFIELD_INTENTS = ["finish_project", "stabilize", "change"] as const;
export type BrownfieldIntent = (typeof BROWNFIELD_INTENTS)[number];

export const CONVENTIONS_POLICIES = [
  "clean_standards_for_new_code",
  "match_existing",
] as const;
export type ConventionsPolicy = (typeof CONVENTIONS_POLICIES)[number];

export const RESCUE_PROMPT_IDS = [
  "rescue.1",
  "rescue.2",
  "rescue.3",
  "rescue.4",
  "rescue.5",
] as const;
export type RescuePromptId = (typeof RESCUE_PROMPT_IDS)[number];

export interface RescuePrompt {
  readonly id: RescuePromptId;
  readonly index: number;
  readonly intentScope: readonly BrownfieldIntent[];
  readonly text: string;
  readonly example: string;
}

/**
 * Five brownfield rescue prompts for semi-built or degraded repositories:
 * 1) End-state vision, 2) Keep vs rebuild triage, 3) Stabilization priority,
 * 4) Next-milestone proof, 5) Conventions policy (F-SB-12).
 */
export const RESCUE_PROMPTS: readonly RescuePrompt[] = [
  {
    id: "rescue.1",
    index: 1,
    intentScope: ["finish_project", "change"],
    text: "What is this project supposed to do when it is finished?",
    example: "A team workspace where users sign in, upload invoices, and export monthly tax summaries.",
  },
  {
    id: "rescue.2",
    index: 2,
    intentScope: ["finish_project", "stabilize"],
    text: "Which existing parts work well enough to keep, and which parts are half-built or broken?",
    example: "Auth and database models work; billing webhooks are stubbed and the dashboard crashes on empty state.",
  },
  {
    id: "rescue.3",
    index: 3,
    intentScope: ["finish_project", "stabilize"],
    text: "What is the biggest blocker or broken flow right now?",
    example: "Tests fail on the checkout route and the background worker drops jobs on restart.",
  },
  {
    id: "rescue.4",
    index: 4,
    intentScope: ["finish_project", "stabilize", "change"],
    text: "What must the next milestone prove so you can ship or demo safely?",
    example: "All existing tests pass, checkout completes end-to-end, and CSV export downloads valid rows.",
  },
  {
    id: "rescue.5",
    index: 5,
    intentScope: ["finish_project", "stabilize", "change"],
    text: "For new code, should we apply clean harness standards or match the repository's existing patterns?",
    example: "Use clean_standards_for_new_code for new modules while keeping existing API shapes.",
  },
];

export interface BrownfieldIntentFormInput {
  readonly intent: BrownfieldIntent;
  readonly conventionsPolicy?: ConventionsPolicy;
  readonly visionSummary?: string;
  readonly targetAreaIds?: readonly string[];
}

export interface BrownfieldIntentForm {
  readonly intent: BrownfieldIntent;
  readonly conventionsPolicy: ConventionsPolicy;
  readonly visionSummary: string;
  readonly targetAreaIds: readonly string[];
  readonly rescuePrompts: readonly RescuePrompt[];
}

export function isBrownfieldIntent(value: string | null | undefined): value is BrownfieldIntent {
  return typeof value === "string" && (BROWNFIELD_INTENTS as readonly string[]).includes(value);
}

export function isConventionsPolicy(value: string | null | undefined): value is ConventionsPolicy {
  return typeof value === "string" && (CONVENTIONS_POLICIES as readonly string[]).includes(value);
}

/**
 * F-SB-12: Default to `clean_standards_for_new_code` for `finish_project` and `stabilize`
 * (or whenever not explicitly overridden), and allow `match_existing` when chosen.
 */
export function resolveConventionsPolicy(
  intent: BrownfieldIntent,
  override?: ConventionsPolicy | null,
): ConventionsPolicy {
  if (override && isConventionsPolicy(override)) return override;
  return intent === "change" ? "match_existing" : "clean_standards_for_new_code";
}

export function rescuePromptsForIntent(intent: BrownfieldIntent): readonly RescuePrompt[] {
  return RESCUE_PROMPTS.filter((prompt) => prompt.intentScope.includes(intent));
}

export function buildBrownfieldIntentForm(input: BrownfieldIntentFormInput): BrownfieldIntentForm {
  const conventionsPolicy = resolveConventionsPolicy(input.intent, input.conventionsPolicy);
  return {
    intent: input.intent,
    conventionsPolicy,
    visionSummary: (input.visionSummary ?? "").trim(),
    targetAreaIds: [...(input.targetAreaIds ?? [])],
    rescuePrompts: rescuePromptsForIntent(input.intent),
  };
}
