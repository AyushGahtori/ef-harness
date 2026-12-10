// The browser the system tier's renderer steps share. Pages come from the test kit's per-process Chromium
// (packages/test-kit/src/browser.ts). Each context a test opens is one real kit context, so pages opened from the same
// context share storage, as they did before the migration.
//
// Concurrent tests (describe.concurrent) must not use the global onTestFinished: it binds to whichever test is current,
// so one test's cleanup could close another test's page. A test therefore passes its own test-context hooks,
// `it("...", async ({ onTestFinished }) => ...)`, and the context closes when that test finishes. A call with no hooks
// (from a beforeAll) closes with the file instead.
//
// A describe reuses one context (`describeContext`). Reef canvases are capped (`holdReefCanvas`).
// Bundles are queued (`enqueueBundle`) and built one at a time so esbuild reuses its parse cache. A parallel
// module-scope build of these graphs stalled the file; do not Promise.all them.
import path from "node:path";
import { afterAll } from "vitest";
import { newPage, type TestPage } from "@ef-harness/test-kit";
import type { BrowserContext, Page } from "playwright";

/**
 * Browser bundles must not load the shared-contracts package index (it pulls in Node). The package name and the
 * `swarm-events.js` subpath both point at that one file; a prefix alias would turn the subpath into a directory.
 */
export function swarmContractAlias(rendererRoot: string): Record<string, string> {
  const file = path.join(rendererRoot, "../../packages/shared-contracts/src/swarm-events.ts");
  return {
    "@ef-harness/shared-contracts/swarm-events.js": file,
    "@ef-harness/shared-contracts": file,
  };
}

export interface PageOptions {
  readonly viewport?: { readonly width: number; readonly height: number };
}

/** The test-context hook a test passes in: `async ({ onTestFinished }) => ...`. */
export interface TestHooks {
  readonly onTestFinished: (fn: () => unknown) => void;
}

// Contexts opened from a beforeAll (no running test) close with the file instead.
const fileScoped: TestPage[] = [];
afterAll(async () => {
  for (const test of fileScoped.splice(0)) await test.close();
});

async function openContext(hooks?: TestHooks): Promise<TestPage> {
  const test = await newPage();
  if (hooks) hooks.onTestFinished(() => test.close());
  else fileScoped.push(test);
  return test;
}

async function openPage(options: PageOptions = {}, hooks?: TestHooks): Promise<Page> {
  const test = await openContext(hooks);
  if (options.viewport) await test.page.setViewportSize(options.viewport);
  return test.page;
}

/** Pages opened from this handle share one kit context. Use in `beforeAll`; it closes with the file. */
export type DescribeContext = Pick<BrowserContext, "newPage">;

/** One browser context for a describe block. The kit's initial blank page is closed; the context stays. */
export async function describeContext(): Promise<DescribeContext> {
  const test = await openContext();
  await test.page.close();
  return { newPage: () => test.context.newPage() };
}

interface BundleJob {
  readonly id: string;
  readonly run: () => Promise<unknown>;
}

const bundleJobs: BundleJob[] = [];
const bundleValues = new Map<string, Promise<unknown>>();

/** Registers a bundle. The build does not start until `startBundleQueue`. */
export function enqueueBundle(id: string, run: () => Promise<unknown>): void {
  if (bundleJobs.some((job) => job.id === id) || bundleValues.has(id)) return;
  bundleJobs.push({ id, run });
}

/** Builds the queue one at a time and resolves when every bundle is ready. Later builds reuse esbuild's parse cache. */
export function startBundleQueue(): Promise<void> {
  if (bundleValues.size > 0) return Promise.all([...bundleValues.values()]).then(() => undefined);
  let chain: Promise<void> = Promise.resolve();
  const pending: Array<Promise<unknown>> = [];
  for (const job of bundleJobs) {
    const value = chain.then(() => job.run());
    bundleValues.set(job.id, value);
    pending.push(value);
    chain = value.then(
      () => undefined,
      () => undefined,
    );
  }
  return Promise.all(pending).then(() => undefined);
}

export function takeBundle<T>(id: string): Promise<T> {
  const value = bundleValues.get(id);
  if (!value) throw new Error(`browser bundle "${id}" was not started`);
  return value as Promise<T>;
}

/** Opens a page on a describe context and closes only the page when the test finishes. */
export async function pageInDescribe(
  ctx: DescribeContext,
  hooks: TestHooks,
  options: PageOptions = {},
): Promise<Page> {
  const page = await ctx.newPage();
  hooks.onTestFinished(() => page.close().catch(() => undefined));
  if (options.viewport) await page.setViewportSize(options.viewport);
  return page;
}

/**
 * Install before the bundle. WebGL creation fails immediately, so a panel test can render Reef markup without a GPU
 * context. Tests that read pixels or the ticker must not install it.
 */
export const BLOCK_WEBGL_SOURCE =
  "(()=>{const proto=HTMLCanvasElement.prototype;const original=proto.getContext;" +
  "proto.getContext=function(type,...args){" +
  "if(type==='webgl'||type==='webgl2'||type==='experimental-webgl'||type==='webgpu')return null;" +
  "return original.call(this,type,...args);};})();";

// Two live WebGL contexts. Three or four at once make Pixi init and 4x playback miss their bounds.
const REEF_CANVAS_LIMIT = 2;
let reefCanvases = 0;
const reefCanvasWaiters: Array<() => void> = [];

function releaseReefCanvas(): void {
  const next = reefCanvasWaiters.shift();
  if (next) next();
  else reefCanvases -= 1;
}

/**
 * Holds one of the four Reef-canvas slots until the test finishes (or until the returned function runs).
 * Register this before opening the page: cleanup runs in reverse order, so the page closes first and the slot
 * frees after the WebGL context is gone.
 */
export async function holdReefCanvas(hooks: TestHooks): Promise<() => void> {
  if (reefCanvases >= REEF_CANVAS_LIMIT) {
    await new Promise<void>((resolve) => {
      reefCanvasWaiters.push(resolve);
    });
  } else {
    reefCanvases += 1;
  }
  let holding = true;
  const release = (): void => {
    if (!holding) return;
    holding = false;
    releaseReefCanvas();
  };
  hooks.onTestFinished(release);
  return release;
}

/** The slice of Playwright's Browser the steps use: newPage, and newContext with newPage and close. */
export const browser = {
  newPage: openPage,
  newContext: async (hooks?: TestHooks): Promise<Pick<BrowserContext, "newPage" | "close">> => {
    const test = await openContext(hooks);
    return {
      newPage: () => test.context.newPage(),
      close: async (): Promise<void> => undefined,
    };
  },
  close: async (): Promise<void> => undefined,
};
