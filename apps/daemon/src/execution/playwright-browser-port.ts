/**
 * The final audit's real browser. Each route is opened in Chromium at each width: page errors, console errors, failed
 * requests, broken images, sideways scrolling and unlabeled controls are read from the rendered page, and a full-page
 * screenshot is kept. Without the Playwright browser it falls back to the Edge or Chrome already on the computer; with
 * none of them the page is reported as not checked, never as passed.
 */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import type { PageInspection, UiPlaywrightContractVerifierPort } from "@ef-harness/integrator";

export interface AuditScreenshot {
  readonly route: string;
  readonly viewport: number;
  readonly path: string;
  readonly ok: boolean;
}

/** The part of Playwright used here. */
export interface AuditPage {
  on(event: "pageerror", handler: (error: Error) => void): void;
  on(event: "console", handler: (message: { type(): string; text(): string }) => void): void;
  on(event: "response", handler: (response: { status(): number; url(): string }) => void): void;
  goto(url: string, options: { waitUntil: "domcontentloaded"; timeout: number }): Promise<{ status(): number } | null>;
  waitForLoadState(state: "load" | "networkidle", options?: { timeout: number }): Promise<void>;
  evaluate<T>(script: string): Promise<T>;
  screenshot(options: { path: string; fullPage: boolean }): Promise<unknown>;
}
export interface AuditBrowser {
  newContext(options: { viewport: { width: number; height: number } }): Promise<{ newPage(): Promise<AuditPage>; close(): Promise<void> }>;
  close(): Promise<void>;
}

export class BrowserUnavailableError extends Error {
  constructor(detail: string) {
    super(`No browser to check the app with. Install Microsoft Edge or Google Chrome, then build again. (${detail})`);
    this.name = "BrowserUnavailableError";
  }
}

interface Chromium {
  launch(options: { headless: boolean; channel?: string }): Promise<AuditBrowser>;
}

/** `playwright` from the daemon's own folders: it is found whether the daemon runs from source, `dist` or its bundle. */
function chromium(): Chromium {
  return (createRequire(import.meta.url)("playwright") as { chromium: Chromium }).chromium;
}

export async function launchAuditBrowser(): Promise<AuditBrowser> {
  const failures: string[] = [];
  for (const channel of [undefined, "msedge", "chrome"]) {
    try {
      return await chromium().launch({ headless: true, ...(channel === undefined ? {} : { channel }) });
    } catch (error) {
      failures.push((error instanceof Error ? error.message : String(error)).split("\n")[0]!);
    }
  }
  throw new BrowserUnavailableError(failures[0] ?? "no launch was tried");
}

/** Read in the page. Kept as text so the daemon's compiler needs no browser types. */
const PAGE_FACTS = `(() => {
  const broken = [...document.images].filter((img) => !img.complete || img.naturalWidth === 0).map((img) => img.getAttribute("src") || "(no src)");
  const named = (el) => (el.getAttribute("aria-label") || el.getAttribute("aria-labelledby") || el.getAttribute("title") || "").trim().length > 0;
  const violations = [];
  for (const button of document.querySelectorAll("button, [role=button]")) {
    if (!named(button) && !(button.textContent || "").trim() && !button.querySelector("img[alt]:not([alt=''])")) violations.push({ id: "button-name", impact: "critical" });
  }
  for (const field of document.querySelectorAll("input, select, textarea")) {
    const type = (field.getAttribute("type") || "").toLowerCase();
    if (["hidden", "submit", "button", "reset", "image"].includes(type)) continue;
    if (!named(field) && !(field.labels && field.labels.length) && !field.getAttribute("placeholder")) violations.push({ id: "label", impact: "serious" });
  }
  for (const img of document.images) if (img.getAttribute("alt") === null) violations.push({ id: "image-alt", impact: "serious" });
  const interactive = [...document.querySelectorAll("button, a[href], input:not([type=hidden]), select, textarea")]
    .slice(0, 60)
    .map((el) => ({ el, rect: el.getBoundingClientRect() }))
    .filter(({ el, rect }) => rect.width >= 4 && rect.height >= 4 && getComputedStyle(el).visibility !== "hidden");
  for (let i = 0; i < interactive.length; i += 1) {
    for (let j = i + 1; j < interactive.length; j += 1) {
      const a = interactive[i], b = interactive[j];
      if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
      const ix = Math.max(0, Math.min(a.rect.right, b.rect.right) - Math.max(a.rect.left, b.rect.left));
      const iy = Math.max(0, Math.min(a.rect.bottom, b.rect.bottom) - Math.max(a.rect.top, b.rect.top));
      const area = ix * iy;
      const minArea = Math.min(a.rect.width * a.rect.height, b.rect.width * b.rect.height);
      if (minArea > 0 && area / minArea >= 0.6) {
        violations.push({ id: "interactive-overlap", impact: "serious" });
        break;
      }
    }
  }
  return {
    brokenImages: broken,
    horizontalOverflow: document.documentElement.scrollWidth > window.innerWidth + 1,
    axeViolations: violations.slice(0, 20),
  };
})()`;

/**
 * W2.1 Hydration Gate: React 18/19 and Next.js report SSR/CSR hydration mismatches via
 * `console.error` or `Warning: Text content did not match...`. Never ignore these as benign dev warnings.
 */
export function isHydrationConsoleError(text: string): boolean {
  return /hydration\s+failed|text\s+content\s+did\s+not\s+match|text\s+content\s+does\s+not\s+match|there\s+was\s+an\s+error\s+while\s+hydrating|expected\s+server\s+html\s+to\s+contain|did\s+not\s+match\.\s+server:|hydrat(?:ion|ing)\s+mismatch/i.test(
    text,
  );
}

/** The crash and the app's own file it happened in, when the browser says so: without it a repair has to guess. */
export function crashText(error: Error): string {
  const file = /https?:\/\/[^/\s]+\/(src\/[^\s?:)]+)/.exec(error.stack ?? "")?.[1];
  return `Uncaught ${error.name}: ${error.message}${file === undefined ? "" : `\nIt happened in ${file}`}`;
}

const slug = (route: string): string => route.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "home";

export interface PlaywrightBrowserPort extends UiPlaywrightContractVerifierPort {
  dispose(): Promise<void>;
  screenshots(): readonly AuditScreenshot[];
}

export function createPlaywrightBrowserPort(input: {
  readonly screenshotDir: string;
  readonly launch?: () => Promise<AuditBrowser>;
}): PlaywrightBrowserPort {
  let browser: AuditBrowser | null = null;
  const shots: AuditScreenshot[] = [];
  return {
    async inspect({ url, viewport }): Promise<PageInspection> {
      browser ??= await (input.launch ?? launchAuditBrowser)();
      const context = await browser.newContext({ viewport: { width: viewport.width, height: viewport.height } });
      const consoleErrors: string[] = [];
      const httpErrors: { url: string; status: number }[] = [];
      const route = new URL(url).pathname;
      try {
        const page = await context.newPage();
        page.on("pageerror", (error) => consoleErrors.push(crashText(error)));
        page.on("console", (message) => {
          const text = message.text();
          // W2.1: React/Next.js hydration mismatches are always hard failures, even when prefixed with "Warning:".
          if ((message.type() === "error" || message.type() === "warning") && isHydrationConsoleError(text)) {
            consoleErrors.push(`React hydration mismatch: ${text}`);
            return;
          }
          // A failed request is reported by its address below; benign React dev warnings are not failures.
          if (message.type() === "error" && !text.startsWith("Failed to load resource") && !text.startsWith("Warning:")) consoleErrors.push(text);
        });
        page.on("response", (response) => {
          const status = response.status();
          const address = response.url();
          // The visitor here is signed out: a page asking "who am I" and being told "nobody" is working. A refused page
          // itself, or a refused script or style, is not.
          if ((status === 401 || status === 403) && address !== url && !/\.(?:m?js|css|html?|png|jpe?g|svg|webp|woff2?)(?:\?|$)/i.test(address)) return;
          if (status >= 400 && !address.endsWith("/favicon.ico")) httpErrors.push({ url: address, status });
        });
        let status = 0;
        try {
          status = (await page.goto(url, { waitUntil: "domcontentloaded", timeout: 60_000 }))?.status() ?? 0;
        } catch (error) {
          consoleErrors.push(`The page did not load: ${error instanceof Error ? error.message.split("\n")[0]! : String(error)}`);
        }
        // Apps that poll or stream never go quiet, so settling is bounded.
        await page.waitForLoadState("networkidle", { timeout: 4_000 }).catch(() => undefined);
        const facts = await page.evaluate<Pick<PageInspection, "brokenImages" | "horizontalOverflow" | "axeViolations">>(PAGE_FACTS);
        fs.mkdirSync(input.screenshotDir, { recursive: true });
        const file = path.join(input.screenshotDir, `${slug(route)}-${String(viewport.width)}.png`);
        await page.screenshot({ path: file, fullPage: true });
        const ok =
          consoleErrors.length === 0 && httpErrors.length === 0 && facts.brokenImages.length === 0 &&
          !facts.axeViolations.some((violation) => violation.impact === "serious" || violation.impact === "critical");
        shots.push({ route, viewport: viewport.width, path: file, ok });
        return { url, status, viewport: viewport.width, httpErrors, consoleErrors, unhandledRejections: [], ...facts };
      } finally {
        await context.close();
      }
    },
    screenshots: () => [...shots],
    async dispose(): Promise<void> {
      const open = browser;
      browser = null;
      await open?.close().catch(() => undefined);
    },
  };
}
