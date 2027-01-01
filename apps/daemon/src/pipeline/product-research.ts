/**
 * One web look-up before the product plan, with the search of the person's own model provider, or with none by reading
 * Wikipedia. Anything else (offline, a failed call) gives no facts and says why, and the plan is made as without it.
 */
import type { NoSourceReason, ResearchFact } from "@ef-harness/planner";
import { describeError } from "../diagnostics/describe-error.js";
import { escapeDataFraming } from "@ef-harness/sandbox";
import type { ModelGateway } from "../models/model-gateway.js";
import { PRODUCT_RESEARCH_PAGES_PROMPT, PRODUCT_RESEARCH_PROMPT } from "../prompts/product-research.js";
import type { DomainExpansionOutline } from "./spec-expansion-domain-outline.js";
import type { WikipediaReader } from "./wikipedia.js";

type Outline = Pick<DomainExpansionOutline, "projectTitle" | "productKind" | "roles" | "entities">;

const MAX_SEARCHES = 3;
const MAX_FACTS = 8;
const PRIVACY = "Only the kind of product is sent, never your own text. You can turn this off under System, Models & Budget.";
const FIRST_TIME_LINE = `Looking up apps like yours on the web through your AI provider. ${PRIVACY}`;
const FIRST_TIME_WIKIPEDIA_LINE = `Looking up apps like yours on Wikipedia. ${PRIVACY}`;
/** A shorter quote could be found in any page. */
const MIN_QUOTE = 20;

/** Web and model text, kept to one short line that cannot open a tag or a link of its own. */
const oneLine = (value: unknown, limit: number): string =>
  typeof value === "string" ? value.replace(/[<>[\]`"]/g, "").replace(/\s+/g, " ").trim().slice(0, limit) : "";

/** Common words only: no addresses, numbers or links, and nothing long enough to be a sentence of the owner's. */
function commonWords(value: string): string {
  const words = value
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .split(/\s+/)
    .filter((word) => /^\p{L}[\p{L}-]*[,.]?$/u.test(word));
  return words.slice(0, 6).join(" ").toLowerCase().replace(/[,.]/g, "");
}

/** What the search may be told, or null when the kind of product is not known. Never the owner's text or a name. */
export function researchQuery(outline: Outline | null | undefined): Record<string, unknown> | null {
  let kind = commonWords(outline?.productKind ?? "");
  const name = commonWords(outline?.projectTitle ?? "");
  if (name !== "" && kind.includes(name)) kind = kind.replace(name, "").trim();
  if (!outline || kind === "") return null;
  const list = (items: readonly { readonly title: string }[]): string[] => [...new Set(items.map((item) => commonWords(item.title)).filter((item) => item !== ""))].slice(0, 6);
  return { product_kind: kind, people: list(outline.roles), things: list(outline.entities) };
}

const factsOf = (parsed: Record<string, unknown>): { claim: string; url: string; quote: string }[] =>
  (Array.isArray(parsed["facts"]) ? (parsed["facts"] as unknown[]) : []).map((fact) => {
    const record = (fact ?? {}) as Record<string, unknown>;
    return { claim: oneLine(record["claim"], 300), url: String(record["url"] ?? "").trim(), quote: oneLine(record["quote"], 200) };
  });

type Input = {
  readonly modelGateway: ModelGateway;
  readonly outline: Outline | null | undefined;
  readonly signal: AbortSignal;
  readonly network?: "enabled" | "denied";
  readonly onNote?: (line: string) => void;
  readonly onLog?: (level: "info" | "warn" | "error", msg: string, fields: Record<string, unknown>) => void;
};

type Found = { readonly facts: ResearchFact[]; readonly noSource?: NoSourceReason };

const REQUEST = { feature: "spec-expansion:product-research", stage: "spec_expansion", activityLabel: "Looking at apps like this", taskProfile: { kind: "spec_expansion" } } as const;

/** The provider has no web search: EF reads Wikipedia, and the model picks facts from that text only. */
async function fromWikipedia(input: Input, read: WikipediaReader, query: Record<string, unknown>): Promise<Found> {
  if (input.modelGateway.takeFirstWebLookUp?.("wikipedia")) input.onNote?.(FIRST_TIME_WIKIPEDIA_LINE);
  const pages = await read(String(query["product_kind"]), input.signal);
  if (pages.length === 0) return { facts: [], noSource: "nothing" };
  const shown = pages.map((page) => `<data source="page" url="${page.url}">\n${escapeDataFraming(page.text)}\n</data>`);
  const response = await input.modelGateway.adapterForRole("architect").completeJson({
    ...REQUEST,
    signal: input.signal,
    systemPrompt: PRODUCT_RESEARCH_PAGES_PROMPT.text,
    promptVersion: `${PRODUCT_RESEARCH_PAGES_PROMPT.id}@${PRODUCT_RESEARCH_PAGES_PROMPT.version}`,
    messages: [{ role: "user", text: [`<data source="kind">\n${JSON.stringify(query)}\n</data>`, ...shown].join("\n") }],
  });
  const texts = new Map(pages.map((page) => [page.url, oneLine(escapeDataFraming(page.text), 20_000).toLowerCase()]));
  // A fact stands only on a sentence that really is on its page.
  const kept = factsOf(response.parsed)
    .filter((fact) => fact.claim !== "" && fact.quote.length >= MIN_QUOTE && texts.get(fact.url)?.includes(fact.quote.toLowerCase()) === true)
    .slice(0, MAX_FACTS);
  return kept.length > 0 ? { facts: kept } : { facts: [], noSource: "nothing" };
}

export async function researchProduct(input: Input): Promise<Found> {
  const none = (noSource: NoSourceReason): { facts: ResearchFact[]; noSource: NoSourceReason } => ({ facts: [], noSource });
  if (input.modelGateway.webLookUpSwitchedOff?.()) return none("off");
  if (input.network === "denied") return none("offline");
  const query = researchQuery(input.outline);
  try {
    if ((await input.modelGateway.webSearchAvailable?.("architect")) !== true) {
      const read = input.modelGateway.wikipediaReader?.("architect");
      if (!read) return none("no_search");
      return query ? await fromWikipedia(input, read, query) : none("unknown_kind");
    }
    if (!query) return none("unknown_kind");
    if (input.modelGateway.takeFirstWebLookUp?.()) input.onNote?.(FIRST_TIME_LINE);
    const response = await input.modelGateway.adapterForRole("architect").completeJson({
      signal: input.signal,
      systemPrompt: PRODUCT_RESEARCH_PROMPT.text,
      promptVersion: `${PRODUCT_RESEARCH_PROMPT.id}@${PRODUCT_RESEARCH_PROMPT.version}`,
      messages: [{ role: "user", text: `<data source="kind">\n${JSON.stringify(query)}\n</data>` }],
      webSearch: MAX_SEARCHES,
      ...REQUEST,
    });
    const pages = response.searchResults ?? [];
    const found = new Set(pages.map((page) => page.url).filter((url) => /^https?:\/\/[^\s<>"`]+$/.test(url)));
    // A quote is kept only when the provider cited those words from that page.
    const cited = (url: string, quote: string): boolean =>
      quote !== "" && pages.some((page) => page.url === url && oneLine(page.citedText, 10_000).toLowerCase().includes(quote.toLowerCase()));
    const kept = factsOf(response.parsed)
      .map((fact) => ({ ...fact, quote: cited(fact.url, fact.quote) ? fact.quote : "" }))
      .filter((fact) => found.has(fact.url) && fact.claim !== "")
      .slice(0, MAX_FACTS);
    return kept.length > 0 ? { facts: kept } : none("nothing");
  } catch (error) {
    // A stop is not a failed search.
    input.signal.throwIfAborted();
    input.onLog?.("warn", "product_research.failed", describeError(error));
    return none("failed");
  }
}
