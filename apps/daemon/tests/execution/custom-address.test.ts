// covers: AREA-EXECUTION — a custom provider's key goes to its own address and never to another company's
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, expect, it } from "vitest";
import { ensureProviderRelay } from "../../src/execution/build-coordinator-runtime.js";

const open: { close(): unknown }[] = [];
afterEach(async () => {
  for (const item of open.splice(0)) await item.close();
});

const coordinator = () =>
  ({
    relayState: null,
    opts: {},
    attemptTokens: new Map([["a", "token-a"]]),
    attemptPolicies: new Map(),
    emit() {},
    getAllowancePacing: () => ({ observeProviderResponse: async () => undefined }),
  }) as never as Parameters<typeof ensureProviderRelay>[0];

async function upstream(): Promise<{ url: string; keys: string[] }> {
  const keys: string[] = [];
  const server = http.createServer((request, response) => {
    keys.push(String(request.headers.authorization));
    response.end("{}");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  open.push(server);
  return { url: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/v1`, keys };
}

it("refuses a custom connection without an address instead of using OpenAI's", async () => {
  await expect(ensureProviderRelay(coordinator(), "custom", "k")).rejects.toThrow(/has no address/);
});

it("starts another relay when the address or the key changes", async () => {
  const self = coordinator();
  const [one, two] = [await upstream(), await upstream()];
  const first = await ensureProviderRelay(self, "custom", "k1", one.url);
  expect(await ensureProviderRelay(self, "custom", "k1", one.url)).toBe(first);
  const second = await ensureProviderRelay(self, "custom", "k1", two.url);
  expect(second).not.toBe(first);
  const third = await ensureProviderRelay(self, "custom", "k2", two.url);
  open.push(third);
  expect(third).not.toBe(second);
});
