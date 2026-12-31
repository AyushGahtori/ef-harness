/**
 * What Google permits (Antigravity terms, section 6): EF starts the owner's own unmodified `agy` and gives it a whole
 * task. Answering single steps of another program's agent loop is not permitted, so no planning, review or EF worker
 * turn ever goes to it.
 */
export const ANTIGRAVITY_PLANNING_REFUSAL =
  "Antigravity can only be used for coding whole tasks. Choose another AI for planning.";

/** For an owner who has no other AI: what planning still needs. */
export const ANTIGRAVITY_NEEDS_PLANNER = `${ANTIGRAVITY_PLANNING_REFUSAL} If Antigravity is your only AI, also connect an API key (a Gemini API key works), another subscription tool or a local model for planning.`;

export const ANTIGRAVITY_NOTICE =
  "Off until you turn it on. EF starts your own unmodified Antigravity CLI (`agy`) and gives it whole coding tasks; it is offered for Workers only. EF never reads your Google login. Google allows this use, but its automated checks have suspended some accounts that used it this way. A suspension affects Antigravity only, and Google allows one appeal. A Gemini API key is the safer choice for heavy use.";

/** Google's limit is unpublished: EF runs no more than this many at once. */
export const ANTIGRAVITY_MAX_WORKERS = 2;
