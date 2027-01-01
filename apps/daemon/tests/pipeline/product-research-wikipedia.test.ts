// covers: product research without web search — Wikipedia read by EF, facts only with a sentence that is really there
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import type { ModelGateway } from "../../src/models/model-gateway.js";
import { createModelGateway } from "../../src/models/model-gateway.js";
import { researchProduct } from "../../src/pipeline/product-research.js";
import { readWikipedia, type WikipediaPage } from "../../src/pipeline/wikipedia.js";

const closers: (() => void)[] = [];
afterEach(() => {
  for (const close of closers.splice(0)) close();
});

const OUTLINE = { projectTitle: "Rosas Bakery Helper", productKind: "bakery order app", roles: [{ title: "Customer" }], entities: [{ title: "Order" }] } as never;
const URL_A = "https://en.wikipedia.org/wiki/Order_management_system";
const PAGE: WikipediaPage = { url: URL_A, title: "Order management system", text: 'An order management system tracks sales.\n\nIt records  the "status" of every order until delivery.' };
const SENTENCE = "It records the status of every order until delivery.";

function gateway(options: { facts?: unknown[]; pages?: readonly WikipediaPage[] | Error; search?: boolean; off?: boolean }) {
  const kinds: string[] = [];
  const prompts: string[] = [];
  const places: (string | undefined)[] = [];
  const model = {
    webLookUpSwitchedOff: () => options.off === true,
    webSearchAvailable: async () => options.search === true,
    wikipediaReader: () => async (kind: string) => {
      kinds.push(kind);
      if (options.pages instanceof Error) throw options.pages;
      return options.pages ?? [PAGE];
    },
    takeFirstWebLookUp: (place?: string) => {
      places.push(place);
      return true;
    },
    adapterForRole: () => ({
      completeJson: async (call: { webSearch?: number; systemPrompt: string; messages: { text: string }[] }) => {
        prompts.push(call.messages[0]!.text);
        return { parsed: { facts: options.facts ?? [] }, searchResults: [] };
      },
    }),
  } as unknown as ModelGateway;
  return { model, kinds, prompts, places };
}

const look = (model: ModelGateway, extra: Partial<Parameters<typeof researchProduct>[0]> = {}) =>
  researchProduct({ modelGateway: model, outline: OUTLINE, signal: new AbortController().signal, ...extra });

describe("with no web search, EF reads Wikipedia", () => {
  it("keeps a fact only when its sentence is on that page, and sends only common words", async () => {
    const g = gateway({
      facts: [
        { claim: "People follow an order's status.", url: URL_A, quote: SENTENCE },
        { claim: "Invented.", url: URL_A, quote: "Bakeries must print a receipt for every loaf." },
        { claim: "No sentence.", url: URL_A, quote: "" },
        { claim: "Too little.", url: URL_A, quote: "order" },
        { claim: "Other page.", url: "https://evil.example/x", quote: SENTENCE },
      ],
    });
    const notes: string[] = [];
    const got = await look(g.model, { onNote: (line) => notes.push(line) });
    expect(got).toEqual({ facts: [{ claim: "People follow an order's status.", url: URL_A, quote: "It records the status of every order until delivery." }] });
    expect(g.kinds).toEqual(["bakery order app"]);
    expect(g.prompts[0]).not.toContain("rosas");
    expect(g.prompts[0]).toContain('<data source="page" url="https://en.wikipedia.org/wiki/Order_management_system">');
    expect(notes).toEqual([expect.stringContaining("Looking up apps like yours on Wikipedia.")]);
    expect(g.places).toEqual(["wikipedia"]);
  });

  it("does not read it when switched off, offline, or when the provider can search", async () => {
    const off = gateway({ off: true });
    expect(await look(off.model)).toEqual({ facts: [], noSource: "off" });
    const offline = gateway({});
    expect(await look(offline.model, { network: "denied" })).toEqual({ facts: [], noSource: "offline" });
    const searches = gateway({ search: true });
    await look(searches.model);
    expect([...off.kinds, ...offline.kinds, ...searches.kinds]).toEqual([]);
  });

  it("says why when there is nothing", async () => {
    expect(await look(gateway({ pages: [] }).model)).toEqual({ facts: [], noSource: "nothing" });
    expect(await look(gateway({ pages: new Error("blocked") }).model)).toEqual({ facts: [], noSource: "failed" });
    expect(await look(gateway({ facts: [] }).model)).toEqual({ facts: [], noSource: "nothing" });
  });

  it("is never reached from a test run through the real gateway", () => {
    expect(createModelGateway({}).wikipediaReader("architect")).toBeNull();
  });
});

/** A local stand-in for the API. */
async function fake(answer: (params: URLSearchParams) => { status?: number; body?: unknown; location?: string } | null) {
  const asked: { params: URLSearchParams; agent: string }[] = [];
  const server = http.createServer((req, res) => {
    const params = new URL(req.url!, "http://localhost").searchParams;
    asked.push({ params, agent: String(req.headers["user-agent"]) });
    const reply = answer(params);
    if (reply === null) return;
    res.writeHead(reply.status ?? 200, reply.location ? { location: reply.location } : { "content-type": "application/json" });
    res.end(JSON.stringify(reply.body ?? {}));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closers.push(() => {
    server.closeAllConnections();
    server.close();
  });
  const testApiUrl = `http://localhost:${String((server.address() as AddressInfo).port)}/w/api.php`;
  return { asked, options: { testApiUrl, resolveHost: async () => ["127.0.0.1"] } };
}

const signal = () => new AbortController().signal;

describe("reading the API", () => {
  it("searches, then takes the openings of at most three pages in the order found", async () => {
    const api = await fake((params) => {
      if (params.get("list") === "search") {
        return { body: { query: { search: params.get("srsearch") === "bakery order software" ? [] : [{ pageid: 2 }, { pageid: 1 }, { pageid: 3 }, { pageid: 4 }] } } };
      }
      return { body: { query: { pages: [{ pageid: 1, title: "Bakery", extract: "Bread is sold." }, { pageid: 2, title: "Order management system", extract: "x".repeat(9_000) }, { pageid: 3, title: "Empty", extract: "" }] } } };
    });
    const pages = await readWikipedia("bakery order app", signal(), api.options);
    expect(pages.map((page) => page.url)).toEqual([URL_A, "https://en.wikipedia.org/wiki/Bakery"]);
    expect(pages[0]!.text).toHaveLength(4_000);
    expect(api.asked.map((one) => one.params.get("srsearch") ?? one.params.get("pageids"))).toEqual(["bakery order software", "bakery order", "2|1|3"]);
    expect(api.asked[2]!.params.get("exintro")).toBe("1");
    for (const one of api.asked) expect(one.agent).toBe("ef-harness-doc-fetcher/1");
  });

  it("follows no redirect, and gives up on a large reply, a slow one, a stop or a private address", async () => {
    const moved = await fake(() => ({ status: 302, location: "https://evil.example/" }));
    await expect(readWikipedia("shop", signal(), moved.options)).rejects.toThrow("status 302");
    expect(moved.asked).toHaveLength(1);
    const large = await fake(() => ({ body: { query: { search: [], filler: "x".repeat(400_000) } } }));
    await expect(readWikipedia("shop", signal(), large.options)).rejects.toThrow("exceeded");
    const slow = await fake(() => null);
    await expect(readWikipedia("shop", signal(), { ...slow.options, timeoutMs: 100 })).rejects.toThrow();
    const stop = new AbortController();
    const stopped = readWikipedia("shop", stop.signal, slow.options);
    stop.abort(new Error("stopped by you"));
    await expect(stopped).rejects.toThrow("stopped by you");
    await expect(readWikipedia("shop", signal(), { resolveHost: async () => ["10.0.0.5"] })).rejects.toThrow("no public address");
  });
});
