/**
 * The five things that go wrong with an AI connection, each said in one plain sentence with what to do next. The
 * sentence is always one of EF's own: a key or a provider's raw answer never reaches the person through it.
 */
export type ConnectionTrouble = "key" | "credit" | "rate" | "usage" | "network" | "model" | "busy";

export const CONNECTIONS_PLACE = "System, Connections";

/** Tight on purpose: a task or a product may well be about "credit cards", "networks" or "models". */
const SIGNS: readonly (readonly [ConnectionTrouble, RegExp])[] = [
  ["model", /model_not_found|no endpoints found for|model [^.]{0,80}(does not exist|is not found|not found|is not available on your|has been retired|decommissioned)/i],
  // Before "rate": OpenAI answers 429 when the money is gone.
  ["credit", /insufficient[_ ](quota|balance|funds|credits?)|credit balance|no credit left|billing_error|billing hard limit|payment required|\(402\)|HTTP 402\b/i],
  ["usage", /usage_limit|usage limit (is )?reached|quota_exhausted|plan allowance limit/i],
  ["rate", /rate_limit|rate.?limit (exceeded|reached|error)|rate.?limited|too many requests|is limiting how fast|resource_exhausted|\(429\)|HTTP 429\b|\b429 Too/i],
  ["key", /invalid[_ ](x-)?api[_ -]?key|incorrect api key|api key not valid|invalid authentication|authentication_error|permission_error|refused the (key|sign-in)|\bunauthorized\b|\(40[13]\)|HTTP 40[13]\b/i],
  ["network", /fetch failed|ENOTFOUND|ECONNREFUSED|ECONNRESET|EAI_AGAIN|ETIMEDOUT|ENETUNREACH|cannot connect to api|getaddrinfo/i],
  ["busy", /provider is overloaded|overloaded_error|\(529\)|HTTP 529\b|\(503\)|HTTP 503\b/i],
];

const KINDS: Readonly<Record<string, ConnectionTrouble>> = {
  auth: "key",
  billing: "credit",
  usage_limit: "usage",
  rate_limit: "rate",
  overloaded: "busy",
};

/** Which connection trouble this is, or null when it is something else. */
export function connectionTrouble(error: unknown): ConnectionTrouble | null {
  const fields = (typeof error === "object" && error !== null ? error : {}) as { name?: unknown; kind?: unknown; message?: unknown; cause?: unknown };
  if (fields.name === "ModelUnavailableError") return "model";
  if (typeof fields.kind === "string" && KINDS[fields.kind] !== undefined) return KINDS[fields.kind]!;
  const cause = fields.cause instanceof Error ? fields.cause.message : "";
  const said = typeof error === "string" ? error : `${typeof fields.message === "string" ? fields.message : ""} ${cause}`;
  return SIGNS.find(([, sign]) => sign.test(said))?.[0] ?? null;
}

/** `again` is what the person does once it is fixed, for example "send your message again". */
export function connectionTroubleText(trouble: ConnectionTrouble, again = "send your message again"): string {
  switch (trouble) {
    case "key":
      return `Your AI provider refused the key. Open ${CONNECTIONS_PLACE} and paste a working key. Then ${again}.`;
    case "credit":
      return `Your AI account has no money left. Add credit on your provider's website. Then ${again}.`;
    case "rate":
      return `Your AI provider says there are too many requests. Wait a minute. Then ${again}.`;
    case "usage":
      return `Your AI plan has used up its limit. Wait until it starts again, or choose another connection under ${CONNECTIONS_PLACE}. Then ${again}.`;
    case "network":
      return `EF could not reach your AI connection. Check your internet. Then ${again}.`;
    case "model":
      return `Your AI account does not have the chosen model. Choose another one under ${CONNECTIONS_PLACE}. Then ${again}.`;
    case "busy":
      return `Your AI provider is busy right now. Wait a few minutes. Then ${again}.`;
  }
}
