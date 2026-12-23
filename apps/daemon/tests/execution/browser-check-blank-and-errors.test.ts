// covers: AREA-AUDIT — browser-check detects blank rendered pages, console errors, and HTTP 5xx/404 asset failures
import { describe, expect, it } from "vitest";
import { problemsOnPage } from "../../src/execution/browser-check.js";
import type { AuditBrowser } from "../../src/execution/playwright-browser-port.js";

function fakeBrowser(opts: {
  readonly status?: number;
  readonly isBlank?: boolean;
  readonly consoleErrors?: readonly string[];
  readonly responses?: readonly { readonly status: number; readonly url: string }[];
}): AuditBrowser {
  return {
    async newContext() {
      return {
        async newPage() {
          const handlers: Record<string, ((arg: unknown) => void)[]> = {};
          return {
            on(event: string, fn: (arg: unknown) => void) {
              (handlers[event] ??= []).push(fn);
            },
            async goto() {
              for (const text of opts.consoleErrors ?? []) {
                for (const fn of handlers.console ?? []) fn({ type: () => "error", text: () => text });
              }
              for (const res of opts.responses ?? []) {
                for (const fn of handlers.response ?? []) fn({ status: () => res.status, url: () => res.url });
              }
              return { status: () => opts.status ?? 200 };
            },
            async waitForLoadState() {
              return undefined;
            },
            async evaluate<T>() {
              return Boolean(opts.isBlank) as unknown as T;
            },
            async screenshot() {
              return undefined;
            },
          } as never;
        },
        async close() {
          return undefined;
        },
      };
    },
    async close() {
      return undefined;
    },
  };
}

describe("browser-check blank page and runtime error detection", () => {
  it("reports a blank page even when HTTP status is 200 and no locators were given", async () => {
    const problems = await problemsOnPage(fakeBrowser({ isBlank: true }), "http://127.0.0.1:41234", "/", []);
    expect(problems.join("\n")).toMatch(/blank page/i);
  });

  it("reports console errors and HTTP 500 / 404 resource errors while allowing 401 auth probes", async () => {
    const problems = await problemsOnPage(
      fakeBrowser({
        isBlank: false,
        consoleErrors: ["Uncaught render failure"],
        responses: [
          { status: 401, url: "http://127.0.0.1:41234/api/me" },
          { status: 404, url: "http://127.0.0.1:41234/src/missing.js" },
          { status: 500, url: "http://127.0.0.1:41234/api/items" },
        ],
      }),
      "http://127.0.0.1:41234",
      "/",
      [],
    );
    expect(problems).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/Uncaught render failure/),
        expect.stringMatching(/HTTP 404.*missing\.js/),
        expect.stringMatching(/HTTP 500.*\/api\/items/),
      ]),
    );
    expect(problems.some((p) => p.includes("/api/me"))).toBe(false);
  });

  it("passes cleanly on a non-blank page with no errors", async () => {
    const problems = await problemsOnPage(
      fakeBrowser({
        isBlank: false,
        responses: [
          { status: 200, url: "http://127.0.0.1:41234/" },
          { status: 401, url: "http://127.0.0.1:41234/api/me" },
        ],
      }),
      "http://127.0.0.1:41234",
      "/",
      [],
    );
    expect(problems).toEqual([]);
  });
});
