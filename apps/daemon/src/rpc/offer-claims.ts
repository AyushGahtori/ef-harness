/**
 * Per-project "offered" flags for two windows on one project (MUST 6). Each window's opening hook asks the daemon before it
 * offers the starter, the welcome-back form, or runs Resume. The first claim for a (kind, run) wins and every other window
 * is told no, so the starter, the welcome-back and Resume each happen once. The flags live in the project's state DB, so they
 * hold across windows and daemon restarts. A new welcome-back run (a new blocked episode) gets a new run id, so its claims
 * start fresh.
 */

export const OFFER_KINDS = ["starter", "welcome_back", "resume"] as const;
export type OfferKind = (typeof OFFER_KINDS)[number];

/** The state-DB meta key holding the claimed "kind:run" keys. */
export const OFFER_CLAIMS_META = "offer_claims";
/** The state-DB meta key holding the id of the current welcome-back run (written when a blocked welcome-back is persisted). */
export const WELCOME_RUN_META = "welcome_back_run_id";

export interface OfferStore {
  getMeta(key: string): string | null;
  setMeta(key: string, value: string): void;
}

export interface OfferClaimResult {
  readonly claimed: boolean;
  readonly key: string;
}

/** Reads the requested kind; anything else is refused so a typo cannot create a claim nobody checks. */
export function readOfferKind(params: Record<string, unknown>): OfferKind {
  const kind = params.kind;
  if (typeof kind === "string" && (OFFER_KINDS as readonly string[]).includes(kind)) return kind as OfferKind;
  throw new Error(`offer.claim needs a kind of ${OFFER_KINDS.join(", ")}`);
}

/**
 * The run a claim belongs to. The starter belongs to the project itself; the welcome-back and Resume belong to the current
 * welcome-back run, so a second run of the same project is offered again.
 */
export function offerRunFor(store: OfferStore, kind: OfferKind): string {
  if (kind === "starter") return "project";
  return store.getMeta(WELCOME_RUN_META) ?? "no-run";
}

function readClaims(store: OfferStore): Set<string> {
  const raw = store.getMeta(OFFER_CLAIMS_META);
  if (!raw) return new Set();
  try {
    const parsed = JSON.parse(raw) as unknown;
    return new Set(Array.isArray(parsed) ? parsed.filter((key): key is string => typeof key === "string") : []);
  } catch {
    return new Set();
  }
}

/** Claims the (kind, run) for this project: true the first time, false for every later window that asks. */
export function claimOffer(store: OfferStore, kind: OfferKind): OfferClaimResult {
  const key = `${kind}:${offerRunFor(store, kind)}`;
  const claims = readClaims(store);
  if (claims.has(key)) return { claimed: false, key };
  claims.add(key);
  store.setMeta(OFFER_CLAIMS_META, JSON.stringify([...claims]));
  return { claimed: true, key };
}
