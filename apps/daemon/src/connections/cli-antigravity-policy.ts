import type { GlobalBrokerDb } from "@ef-harness/db";

/**
 * The owner's decision: Antigravity serves every job, as an API connection does. Google's terms (section 6) allow
 * handing the owner's own unmodified `agy` whole tasks, not using it as the model behind another app, which planning
 * and review do. So it is off until the owner reads the warning and accepts it. What stays: `agy` is started
 * normally, its Google login is never read, and a quota or refusal is never retried.
 */
export const ANTIGRAVITY_NOTICE =
  "Off until you turn it on. EF uses your own unmodified Antigravity CLI (`agy`) for planning, review and coding. Google's terms allow handing it whole tasks, but do not allow using it as the model behind another app, which is what planning and review do. Google may suspend your Antigravity access, and has suspended accounts for less. You decide, and you carry that risk. A Gemini API key does the same jobs without it.";

/** Raised when the notice says something else: an earlier acceptance was of a different text. */
export const ANTIGRAVITY_NOTICE_VERSION = 2;

/** Where the owner's "yes, use it" is stored, in the shape the Gemini one has. */
export const ANTIGRAVITY_SETTINGS_KEY = "ef_antigravity_cli_opt_in";

export const ANTIGRAVITY_OFF = "Antigravity CLI is off: open System, Connections, read its warning and turn it on.";

/** Google's limit is unpublished: EF runs this many at once unless the owner sets another number. */
export const ANTIGRAVITY_MAX_WORKERS = 2;

export function isAntigravityAccepted(broker: Pick<GlobalBrokerDb, "writer"> | null | undefined): boolean {
  try {
    const row = broker?.writer.get("SELECT value FROM settings WHERE key = ?", [ANTIGRAVITY_SETTINGS_KEY]) as { value?: unknown } | undefined;
    if (typeof row?.value !== "string") return false;
    const saved = JSON.parse(row.value) as { enabled?: unknown; optedIn?: unknown; noticeVersion?: unknown };
    return saved.enabled === true && saved.optedIn === true && saved.noticeVersion === ANTIGRAVITY_NOTICE_VERSION;
  } catch {
    return false;
  }
}

export type AntigravityRefusalKind = "quota_exhausted" | "account_refused";

/** Why no further `agy` is started, for planning, review and coding alike, until the owner acts. */
let refusal: { readonly kind: AntigravityRefusalKind; readonly message: string } | null = null;

export const antigravityRefusal = (): typeof refusal => refusal;

export function noteAntigravityRefusal(kind: AntigravityRefusalKind, said: string): string {
  const why =
    kind === "quota_exhausted"
      ? "its usage limit is reached, so wait for the reset or choose another AI"
      : "Google refused your account, so check it with Google or choose another AI";
  refusal ??= { kind, message: `EF stopped using Antigravity because ${why} (it said: ${said.replace(/\s+/g, " ").slice(0, 160)}).` };
  return refusal.message;
}

/** The owner started a build, turned it on again or tested it: it may be tried once more. */
export function clearAntigravityRefusal(): void {
  refusal = null;
}
