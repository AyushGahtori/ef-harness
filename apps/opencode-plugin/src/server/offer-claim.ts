import type { ActionForms } from "./action-forms.js";
import type { HarnessdClient } from "./harnessd/client.js";
import { offerStarter } from "./starter.js";

/**
 * Two windows on one project (MUST 6). Each window asks the daemon before it offers the starter, offers the welcome-back, or
 * runs Resume. The daemon keeps one claim per (kind, run) for the project, so the first window to ask wins and the others
 * do nothing. The daemon's answer is the only source of truth: this module never remembers a claim of its own.
 */

export type OfferKind = "starter" | "welcome_back" | "resume";

const rec = (value: unknown): Record<string, unknown> => (value && typeof value === "object" ? (value as Record<string, unknown>) : {});

/**
 * True when this window may take the step. Only an explicit `claimed: false` says another window has it. A failed call
 * rejects, so each caller decides what a failed claim means for its step.
 */
export async function claimOffer(client: Pick<HarnessdClient, "call">, kind: OfferKind): Promise<boolean> {
  const result = rec(await client.call("offer.claim", { kind }, { timeoutMs: 15_000 }));
  return result.claimed !== false;
}

/**
 * Offers the starter unless another window of this project has already offered it. A failed claim still offers: the
 * starter is a question that changes nothing, and the claim on any action it leads to is checked again.
 */
export async function offerStarterOnce(
  client: Pick<HarnessdClient, "call">,
  actionForms: ActionForms,
  sessionID: string,
  onStory: (sessionID: string, story: string) => Promise<void>,
  say: (sessionID: string, text: string) => Promise<void>,
): Promise<boolean> {
  const mayOffer = await claimOffer(client, "starter").catch(() => true);
  if (!mayOffer) return false;
  await offerStarter(actionForms, sessionID, onStory, say);
  return true;
}
