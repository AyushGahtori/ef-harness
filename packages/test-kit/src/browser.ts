// System tier only: one Chromium per vitest process, a fresh context and page per test. The browser is kept on
// globalThis so it survives module reloads; it is closed when the process exits, not per file.
// Not exercised by this kit's own tests (the examples use git only). Any system test that uses it must say so.
import type { Browser, BrowserContext, Page } from "playwright";

const BROWSER_KEY = Symbol.for("@ef-harness/test-kit/browser");

interface SharedBrowser {
  readonly browser: Promise<Browser>;
}

function shared(): SharedBrowser {
  const store = globalThis as unknown as Record<symbol, SharedBrowser | undefined>;
  let entry = store[BROWSER_KEY];
  if (!entry) {
    const launched = import("playwright").then((mod) => mod.chromium.launch({ headless: true }));
    entry = { browser: launched };
    store[BROWSER_KEY] = entry;
    process.once("exit", () => {
      void launched.then((browser) => browser.close()).catch(() => undefined);
    });
  }
  return entry;
}

export interface TestPage {
  readonly page: Page;
  readonly context: BrowserContext;
  /** Closes the context (and the page with it). */
  close(): Promise<void>;
}

/** A new browser context and page on the worker's shared Chromium. Close it when the test ends. */
export async function newPage(): Promise<TestPage> {
  const browser = await shared().browser;
  const context = await browser.newContext();
  const page = await context.newPage();
  return {
    page,
    context,
    close: () => context.close(),
  };
}
