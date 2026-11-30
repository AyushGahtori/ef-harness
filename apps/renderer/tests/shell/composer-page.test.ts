import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { createDaemonSnapshot } from "../../src/shell/daemon-store.js";
import { createConnectedShell } from "../../src/shell/shell.js";

const require = createRequire(import.meta.url);
const chrome = ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"].find((file) => existsSync(file)) ?? "";
const rendererRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

describe("composer page", () => {
  it.skipIf(chrome.length === 0)("lets a typed message leave the box and routes the live controls", async () => {
    const esbuild = require("esbuild") as typeof import("esbuild");
    const { chromium } = require("playwright") as typeof import("playwright");
    const bundled = await esbuild.build({
      absWorkingDir: rendererRoot,
      stdin: {
        contents: `export { bindProductPage } from "./src/app/bind-page.tsx";\n`,
        resolveDir: rendererRoot,
        sourcefile: "composer-page-entry.ts",
      },
      bundle: true,
      format: "iife",
      globalName: "HarnessPage",
      write: false,
      platform: "browser",
      target: "es2022",
    });
    const script = bundled.outputFiles?.[0]?.text ?? "";
    expect(script.length).toBeGreaterThan(0);
    const { shell } = createConnectedShell({ snapshot: createDaemonSnapshot({ run: "running" }) });
    shell.activate("open-settings");
    const html = shell.renderHtml();
    shell.dispose();
    const browser = await chromium.launch({
      executablePath: chrome,
      headless: true,
      args: ["--no-sandbox", "--disable-dev-shm-usage"],
    });
    try {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      await page.setContent(`<!doctype html><div id="app"></div><script>${script}</script><script>
        const calls = [];
        const sent = [];
        const html = ${JSON.stringify(html)};
        const shell = {
          renderHtml() { return html; },
          daemon: { subscribe() { return function () {}; } },
          saveProviderKey(provider, rawKey) { calls.push(["save", provider, rawKey]); },
          sendComposer(text) { sent.push(text); return text.trim().length > 0; },
          noteProviderKeySave() {},
          noteChatSend() {},
          noteUpdateStatus() {},
          applyKey(input) { calls.push(["key", input.key, input.ctrl === true]); return input.ctrl === true; },
          activate(command) { calls.push(["activate", command]); }
        };
        const live = { sentMethods: [], snapshotApplied: true, subscribeStatus: "live", onRpcResult: null };
        HarnessPage.bindProductPage(document.getElementById("app"), { shell, live, update: null })();
        window.__calls = calls;
        window.__sent = sent;
      </script>`);
      const send = page.getByRole("button", { name: "Send" });
      await expect.poll(async () => send.isDisabled()).toBe(true);
      await page.locator("#composer-input").fill("HI");
      await expect.poll(async () => send.isDisabled()).toBe(false);
      await send.click();
      await page.locator("#composer-input").fill("hello");
      await page.locator("#composer-input").press("Enter");
      await page.locator("#composer-input").press("Enter");
      await page.getByRole("button", { name: "Plan phase" }).click();
      await page.getByRole("tab", { name: "Board" }).click();
      await page.getByRole("button", { name: "Connections and settings" }).click();
      await page.getByRole("radio", { name: "dark theme" }).click();
      await page.getByRole("tab", { name: "Chat" }).click();
      await page.getByRole("button", { name: "Dictate" }).click();
      await page.getByRole("button", { name: "Pause" }).click();
      await page.getByRole("button", { name: "Focus mode" }).click();
      await page.locator("#provider-select").selectOption("openai");
      await page.locator("#provider-api-key").fill("test-key");
      await page.getByRole("button", { name: "Save API key" }).click();
      await page.keyboard.press("Control+2");
      const sent = await page.evaluate(() => (window as unknown as { __sent: string[] }).__sent);
      const calls = await page.evaluate(() => (window as unknown as { __calls: unknown[][] }).__calls);
      expect(sent).toEqual(["HI", "hello"]);
      expect(await page.locator("#composer-input").inputValue()).toBe("");
      expect(calls).toContainEqual(["activate", "phase:plan"]);
      expect(calls).toContainEqual(["activate", "tab:board"]);
      expect(calls).toContainEqual(["activate", "open-settings"]);
      expect(calls).toContainEqual(["activate", "theme:dark"]);
      expect(calls).toContainEqual(["activate", "filter:chat"]);
      expect(calls).toContainEqual(["activate", "dictate"]);
      expect(calls).toContainEqual(["activate", "pause"]);
      expect(calls).toContainEqual(["activate", "toggle-focus"]);
      expect(calls).toContainEqual(["save", "openai", "test-key"]);
      expect(calls).toContainEqual(["key", "2", true]);
    } finally {
      // A wedged Chromium can hang close() on Windows; teardown is best effort so a suite never fails
    // only because the browser did not exit.
    await Promise.race([browser.close().catch(() => undefined), new Promise((resolve) => setTimeout(resolve, 5_000))]);
    }
  }, 40_000);
});
