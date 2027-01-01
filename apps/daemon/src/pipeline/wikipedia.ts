/**
 * Wikipedia's public API, read by EF itself for a provider without web search. Only en.wikipedia.org is asked, through
 * the documentation fetcher's transport: a pinned public address, a size limit, and no redirect is ever followed.
 */
import { lookup } from "node:dns/promises";
import { DirectResearcherAllowlistProxy, isBlockedAddress, type DocFetcherAllowlistProxyServer } from "@ef-harness/sandbox";

const API = "https://en.wikipedia.org/w/api.php";
const MAX_PAGES = 3;
const MAX_BYTES = 300_000;
const MAX_PAGE_CHARS = 4_000;
const TOTAL_MS = 8_000;
/** Words of a product kind that say nothing about its subject. */
const FILLER = /\b(?:app|application|web|website|tool|simple|small|online)\b/g;

export interface WikipediaPage {
  readonly url: string;
  readonly title: string;
  readonly text: string;
}

export interface WikipediaOptions {
  readonly transport?: DocFetcherAllowlistProxyServer;
  readonly resolveHost?: (hostname: string) => Promise<readonly string[]>;
  readonly timeoutMs?: number;
  /** Tests only: a local server in place of Wikipedia, which may then be on this machine. */
  readonly testApiUrl?: string;
}

export type WikipediaReader = (kind: string, signal: AbortSignal) => Promise<readonly WikipediaPage[]>;

const resolveAll = async (hostname: string): Promise<readonly string[]> => (await lookup(hostname, { all: true, verbatim: true })).map((entry) => entry.address);

/** Rejects as soon as the signal aborts: neither the name look-up nor the transport can be stopped from outside. */
function unlessAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const stop = (): void => reject(signal.reason as Error);
    signal.addEventListener("abort", stop, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
  });
}

/** The first pages about apps of this kind, with their plain-text openings. Throws when Wikipedia cannot be read. */
export async function readWikipedia(kind: string, signal: AbortSignal, options: WikipediaOptions = {}): Promise<readonly WikipediaPage[]> {
  const total = options.timeoutMs ?? TOTAL_MS;
  const limit = AbortSignal.any([signal, AbortSignal.timeout(total)]);
  const transport = options.transport ?? new DirectResearcherAllowlistProxy({ testOnlyLoopbackOverride: options.testApiUrl !== undefined });
  const api = new URL(options.testApiUrl ?? API);
  const addresses = await unlessAborted((options.resolveHost ?? resolveAll)(api.hostname), limit);
  if (addresses.length === 0 || addresses.some((address) => isBlockedAddress(address, { allowLoopbackFixture: options.testApiUrl !== undefined }))) {
    throw new Error("wikipedia: no public address");
  }

  const ask = async (params: Record<string, string>): Promise<Record<string, unknown>> => {
    const url = new URL(api);
    url.search = new URLSearchParams({ action: "query", format: "json", formatversion: "2", ...params }).toString();
    const response = await unlessAborted(
      transport.fetch({ method: "GET", profile: "researcher", url: url.href, pinnedAddress: addresses[0]!, servername: api.hostname, timeoutMs: total, maxBytes: MAX_BYTES }),
      limit,
    );
    // A redirect is a failure too: it could lead to another host.
    if (response.status !== 200) throw new Error(`wikipedia: status ${String(response.status)}`);
    const body = JSON.parse(Buffer.from(response.body).toString("utf8")) as { query?: Record<string, unknown> };
    return body.query ?? {};
  };

  const subject = kind.replace(FILLER, " ").replace(/\s+/g, " ").trim();
  let ids: number[] = [];
  // "... software" finds the article on such programs; the words alone are the second try.
  for (const words of subject === "" ? [kind] : [`${subject} software`, subject]) {
    const found = (await ask({ list: "search", srsearch: words, srlimit: String(MAX_PAGES) }))["search"];
    ids = (Array.isArray(found) ? (found as { pageid?: unknown }[]) : []).map((hit) => Number(hit.pageid)).filter((id) => Number.isSafeInteger(id) && id > 0).slice(0, MAX_PAGES);
    if (ids.length > 0) break;
  }
  if (ids.length === 0) return [];

  const got = (await ask({ prop: "extracts", exintro: "1", explaintext: "1", exlimit: String(MAX_PAGES), pageids: ids.join("|") }))["pages"];
  const pages = Array.isArray(got) ? (got as { pageid?: unknown; title?: unknown; extract?: unknown }[]) : [];
  return ids.flatMap((id) => {
    const page = pages.find((item) => Number(item.pageid) === id);
    if (typeof page?.title !== "string" || typeof page.extract !== "string" || page.extract.trim() === "") return [];
    // The address is made here, never taken from the reply.
    const url = `https://en.wikipedia.org/wiki/${encodeURIComponent(page.title.replaceAll(" ", "_"))}`;
    return [{ url, title: page.title, text: page.extract.slice(0, MAX_PAGE_CHARS) }];
  });
}
