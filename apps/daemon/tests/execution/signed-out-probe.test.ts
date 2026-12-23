// covers: AREA-DAEMON-FEAT — a signed-out page being refused is not a broken page
import { describe, expect, it } from "vitest";
import { tempDir } from "@ef-harness/test-kit";
import { createPlaywrightBrowserPort, type AuditBrowser } from "../../src/execution/playwright-browser-port.js";

function browserAnswering(responses: readonly (readonly [string, number])[]): AuditBrowser {
  let onResponse: (response: { status(): number; url(): string }) => void = () => undefined;
  const page = {
    on: (event: string, handler: never) => {
      if (event === "response") onResponse = handler;
    },
    goto: async () => {
      for (const [url, status] of responses) onResponse({ url: () => url, status: () => status });
      return { status: () => 200 };
    },
    waitForLoadState: async () => undefined,
    evaluate: async () => ({ brokenImages: [], horizontalOverflow: false, axeViolations: [] }),
    screenshot: async () => undefined,
  };
  return { newContext: async () => ({ newPage: async () => page as never, close: async () => undefined }), close: async () => undefined };
}

describe("requests refused to a signed-out visitor", () => {
  it("leaves out 401 and 403 from the page's calls, and keeps everything else", async () => {
    const site = "http://127.0.0.1:4000";
    const port = createPlaywrightBrowserPort({
      screenshotDir: tempDir("ef-probe"),
      launch: async () => browserAnswering([[`${site}/api/me`, 401], [`${site}/api/admin`, 403], [`${site}/app.js`, 403], [`${site}/api/items`, 500], [`${site}/api/gone`, 404]]),
    });
    const seen = await port.inspect({ url: `${site}/`, viewport: { width: 1280, height: 800 } } as never);
    expect(seen.httpErrors).toEqual([{ url: `${site}/app.js`, status: 403 }, { url: `${site}/api/items`, status: 500 }, { url: `${site}/api/gone`, status: 404 }]);
    await port.dispose();
  });
});
