import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser } from "playwright";

const here = path.dirname(fileURLToPath(import.meta.url));
const rendererRoot = path.resolve(here, "..", "..");
const distAppDir = path.join(rendererRoot, "dist", "app");
const screenshotDir = path.join(os.tmpdir(), "ef-canvas-screenshots");

// Realistic non-todo project (Budget & Expense Tracker) — zero hardcoded mockup text
const REALISTIC_ARCHITECTURE = {
  hasExistingCode: false,
  revision: {
    revisionId: "rev-budget-1",
    revisionNumber: 1,
    projectId: "proj-budget-app",
    publishedAt: Date.now(),
    viewLevel: 4,
    nodes: [
      { id: "scr-dashboard", kind: "arch_node", title: "Spending Dashboard", text: "Monthly overview and category totals.", fields: { arch_role: "screen", route: "/" } },
      { id: "scr-reports", kind: "arch_node", title: "Monthly Reports", text: "Printable category breakdown.", fields: { arch_role: "screen", route: "/reports" } },
      { id: "flow-add-expense", kind: "arch_node", title: "Log an Expense", text: "User enters amount, category, and date.", fields: { arch_role: "flow" } },
      { id: "flow-export-csv", kind: "arch_node", title: "Export Monthly CSV", text: "User downloads filtered transactions.", fields: { arch_role: "flow" } },
      { id: "F-ExpenseLedger", kind: "feature", title: "Expense Ledger", text: "Add, edit, filter, and categorize personal expenses.", fields: { arch_role: "feature", task_state: "working" } },
      { id: "F-BudgetLimits", kind: "feature", title: "Category Budget Limits", text: "Set monthly spending caps with threshold warnings.", fields: { arch_role: "feature", task_state: "done" } },
      { id: "F-CsvExport", kind: "feature", title: "CSV Statement Export", text: "Export filtered ledger rows to RFC 4180 CSV.", fields: { arch_role: "feature", task_state: "held" } },
      { id: "mod-ledger-engine", kind: "arch_node", title: "Ledger Aggregation Engine", text: "Computes running balances and category rollups.", fields: { arch_role: "module" } },
      { id: "mod-csv-writer", kind: "arch_node", title: "CSV Serializer", text: "Escapes commas and formats ISO dates.", fields: { arch_role: "module" } },
      { id: "ent-expense", kind: "entity", title: "Expense Entry", text: "Amount in cents, category, timestamp, note.", fields: { arch_role: "entity" } },
      { id: "ent-budget", kind: "entity", title: "Budget Cap", text: "Category limit per calendar month.", fields: { arch_role: "entity" } },
      { id: "evt-expense-logged", kind: "arch_node", title: "ExpenseLogged", text: "Fired when a new expense entry is saved.", fields: { arch_role: "event" } },
      { id: "evt-cap-exceeded", kind: "arch_node", title: "BudgetCapExceeded", text: "Fired when spending crosses 100% of a cap.", fields: { arch_role: "event" } },
      { id: "seam:storage-adapter", kind: "arch_node", title: "seam: Browser Storage Adapter", text: "Persistence boundary over IndexedDB.", fields: { arch_role: "seam" } },
      { id: "seam:download-api", kind: "arch_node", title: "seam: File Download Trigger", text: "Blob URL export boundary.", fields: { arch_role: "seam" } },
      { id: "stack-react", kind: "arch_node", title: "React 19", text: "UI rendering framework.", fields: { arch_role: "stack" } },
      { id: "stack-vite", kind: "arch_node", title: "Vite", text: "Frontend bundler and dev server.", fields: { arch_role: "stack" } },
      { id: "qt-offline", kind: "arch_node", title: "Works offline with zero network calls", text: "All data stays local on device.", fields: { arch_role: "quality_target" } },
      { id: "dec-conflict-currency", kind: "decision", title: "Multi-currency rounding clash", text: "Ledger uses integer cents while CSV export expects decimals.", fields: { conflict: true, basis: "proposed", options: ["Store integer minor units", "Store decimal strings"] } },
      { id: "q-open-archive", kind: "arch_node", title: "Auto-archive expenses older than 2 years?", text: "Needs user confirmation before retention rules are finalized.", fields: { arch_role: "open_question", decision_status: "open" } },
      { id: "dec-delegated-idb", kind: "decision", title: "IndexedDB for local storage", text: "Chosen automatically for structured offline queries.", fields: { basis: "delegated" } },
      {
        id: "diagram:data_flow",
        kind: "arch_node",
        title: "Data Flow",
        text: "Interactive data flow",
        fields: {
          arch_role: "diagram",
          diagram_kind: "data_flow",
          mermaid: `flowchart LR
            User[Account Owner] -->|logs expense| F-ExpenseLedger[Expense Ledger]
            F-ExpenseLedger -->|aggregates| mod-ledger-engine[Ledger Aggregation Engine]
            mod-ledger-engine -->|persists| ent-expense[Expense Entry]
            F-ExpenseLedger -->|emits| evt-expense-logged[ExpenseLogged]
            F-BudgetLimits[Category Budget Limits] -->|alerts| evt-cap-exceeded[BudgetCapExceeded]`,
        },
      },
      {
        id: "diagram:context",
        kind: "arch_node",
        title: "System Context",
        text: "Big picture",
        fields: {
          arch_role: "diagram",
          diagram_kind: "context",
          mermaid: `flowchart LR
            Owner[Household User] -->|manages budget| App[Budget Tracker Web App]
            App -->|reads & writes| IDB[Browser IndexedDB]
            App -->|exports| CSV[Local CSV File]`,
        },
      },
    ],
    edges: [
      { src: "scr-dashboard", type: "triggers", dst: "F-ExpenseLedger" },
      { src: "flow-add-expense", type: "triggers", dst: "F-ExpenseLedger" },
      { src: "scr-reports", type: "triggers", dst: "F-CsvExport" },
      { src: "flow-export-csv", type: "triggers", dst: "F-CsvExport" },
      { src: "F-ExpenseLedger", type: "uses", dst: "mod-ledger-engine" },
      { src: "F-ExpenseLedger", type: "writes", dst: "ent-expense" },
      { src: "F-ExpenseLedger", type: "emits", dst: "evt-expense-logged" },
      { src: "F-ExpenseLedger", type: "obeys", dst: "qt-offline" },
      { src: "mod-ledger-engine", type: "depends_on", dst: "seam:storage-adapter" },
      { src: "F-BudgetLimits", type: "reads", dst: "ent-budget" },
      { src: "F-BudgetLimits", type: "emits", dst: "evt-cap-exceeded" },
      { src: "F-CsvExport", type: "uses", dst: "mod-csv-writer" },
      { src: "mod-csv-writer", type: "depends_on", dst: "seam:download-api" },
      { src: "dec-conflict-currency", type: "contradicts", dst: "F-ExpenseLedger" },
      { src: "dec-conflict-currency", type: "contradicts", dst: "F-CsvExport" },
      { src: "q-open-archive", type: "cites", dst: "F-ExpenseLedger" },
      { src: "dec-delegated-idb", type: "cites", dst: "seam:storage-adapter" },
    ],
    knowledgeGraphLinks: [],
  },
  layout: [],
  outline: { nodes: [], edges: [] },
};

function startStaticServer(root: string): Promise<{ server: http.Server; url: string }> {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const reqPath = (req.url ?? "/").split("?")[0] ?? "/";
      const rel = reqPath === "/" ? "index.html" : reqPath.replace(/^\/+/, "");
      const filePath = path.join(root, rel);
      if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
        res.writeHead(404);
        res.end("Not found");
        return;
      }
      const ext = path.extname(filePath);
      const mime =
        ext === ".html"
          ? "text/html; charset=utf-8"
          : ext === ".js"
            ? "application/javascript; charset=utf-8"
            : ext === ".css"
              ? "text/css; charset=utf-8"
              : "application/octet-stream";
      res.writeHead(200, { "Content-Type": mime });
      fs.createReadStream(filePath).pipe(res);
    });
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      resolve({ server, url: `http://127.0.0.1:${String(port)}` });
    });
  });
}

describe("Built renderer bundle — Canvas 5 views, controls, responsive layout & screenshots", () => {
  let server: http.Server;
  let baseUrl: string;
  let browser: Browser;

  beforeAll(async () => {
    expect(fs.existsSync(path.join(distAppDir, "app.js"))).toBe(true);
    expect(fs.existsSync(path.join(distAppDir, "app.css"))).toBe(true);
    fs.mkdirSync(screenshotDir, { recursive: true });
    const started = await startStaticServer(distAppDir);
    server = started.server;
    baseUrl = started.url;
    browser = await chromium.launch({ headless: true });
  }, 30_000);

  afterAll(async () => {
    await browser?.close();
    server?.close();
  });

  it("renders all 5 views cleanly in real Chromium, exercises every control, passes layout invariants, and captures screenshots", async () => {
    const context = await browser.newContext({ viewport: { width: 1900, height: 1050 } });
    const page = await context.newPage();
    page.setDefaultTimeout(6_000);

    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await page.goto(`${baseUrl}/index.html?embed=1&tab=canvas&project=proj-budget-app&theme=dark`, {
      waitUntil: "domcontentloaded",
    });

    // Attach a real binary-framed MessagePort matching LivePreloadPort
    await page.evaluate((archPayload) => {
      const channel = new MessageChannel();
      const sentCalls: Array<{ method: string; params: Record<string, unknown> }> = [];
      (window as unknown as { __efRpcCalls: typeof sentCalls }).__efRpcCalls = sentCalls;

      function encodeFrame(obj: unknown): string {
        const body = new TextEncoder().encode(JSON.stringify(obj));
        const out = new Uint8Array(5 + body.byteLength);
        new DataView(out.buffer).setUint32(0, body.byteLength, false);
        out[4] = 0;
        out.set(body, 5);
        let bin = "";
        for (let i = 0; i < out.byteLength; i += 1) bin += String.fromCharCode(out[i]!);
        return `bytes:${btoa(bin)}`;
      }

      function decodeFrame(data: unknown): Record<string, unknown> | null {
        if (typeof data !== "string" || !data.startsWith("bytes:")) return null;
        const bin = atob(data.slice("bytes:".length));
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
        const len = new DataView(bytes.buffer).getUint32(0, false);
        const json = new TextDecoder().decode(bytes.subarray(5, 5 + len));
        return JSON.parse(json) as Record<string, unknown>;
      }

      channel.port1.start();
      channel.port1.addEventListener("message", (event) => {
        const msg = decodeFrame(event.data);
        if (!msg || typeof msg.id !== "number" || typeof msg.method !== "string") return;
        const params = (msg.params && typeof msg.params === "object" ? msg.params : {}) as Record<string, unknown>;
        sentCalls.push({ method: msg.method, params });

        if (msg.method === "snapshot.get") {
          channel.port1.postMessage(
            encodeFrame({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                as_of_seq: 1,
                stream_epoch: "1",
                sections: {
                  project: { projectId: "proj-budget-app", title: "Budget Tracker", phase: "build" },
                  architecture: archPayload,
                },
              },
            }),
          );
          return;
        }
        if (msg.method === "events.subscribe") {
          channel.port1.postMessage(encodeFrame({ jsonrpc: "2.0", id: msg.id, result: { status: "live" } }));
          return;
        }
        if (msg.method === "canvas.architecture.snapshot") {
          channel.port1.postMessage(encodeFrame({ jsonrpc: "2.0", id: msg.id, result: archPayload }));
          return;
        }
        if (msg.method === "canvas.intent.ask") {
          channel.port1.postMessage(
            encodeFrame({
              jsonrpc: "2.0",
              id: msg.id,
              result: { answer: "Expense Ledger stores entries in IndexedDB and emits ExpenseLogged." },
            }),
          );
          return;
        }
        if (msg.method === "canvas.intent.impact") {
          channel.port1.postMessage(
            encodeFrame({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                summary: "Changing Expense Ledger affects Ledger Aggregation Engine and Expense Entry.",
                impactedNodeIds: ["mod-ledger-engine", "ent-expense"],
              },
            }),
          );
          return;
        }
        channel.port1.postMessage(encodeFrame({ jsonrpc: "2.0", id: msg.id, result: { ok: true, accepted: true } }));
      });

      window.postMessage("ef-port", "*", [channel.port2]);
      setTimeout(() => {
        channel.port1.postMessage({ type: "status", status: "connected" });
      }, 20);
    }, REALISTIC_ARCHITECTURE);

    // Wait for Canvas root and cards to render
    await page.waitForSelector(".ef-canvas-root .ef-card-node", { timeout: 10_000 });
    await page.waitForTimeout(350);

    // 1. Single live root: no duplicate static toolbar, no "Rendering diagram...", honest status pill
    expect(await page.locator(".canvas-surface").count()).toBe(0);
    expect(await page.getByText("Rendering diagram").count()).toBe(0);
    expect(await page.getByTestId("canvas-status-pill").textContent()).toContain("Up to date");
    expect(await page.getByTestId("canvas-status-pill").textContent()).not.toContain("Verified");

    // Verify zero horizontal scroll & non-overlapping cards at 1900px
    const layout1900 = await page.evaluate(() => {
      const overflow = document.documentElement.scrollWidth - window.innerWidth;
      const cards = Array.from(document.querySelectorAll<HTMLElement>(".ef-card-node")).map((el) => {
        const r = el.getBoundingClientRect();
        return { id: el.dataset.nodeId ?? "", left: r.left, top: r.top, right: r.right, bottom: r.bottom, w: r.width, h: r.height };
      });
      let overlaps = 0;
      for (let i = 0; i < cards.length; i += 1) {
        for (let j = i + 1; j < cards.length; j += 1) {
          const a = cards[i]!;
          const b = cards[j]!;
          const hit = a.left < b.right - 2 && a.right > b.left + 2 && a.top < b.bottom - 2 && a.bottom > b.top + 2;
          if (hit) overlaps += 1;
        }
      }
      return { overflow, count: cards.length, overlaps, allNonZero: cards.every((c) => c.w > 20 && c.h > 14) };
    });
    expect(layout1900.overflow).toBeLessThanOrEqual(1);
    expect(layout1900.count).toBeGreaterThanOrEqual(5);
    expect(layout1900.allNonZero).toBe(true);
    expect(layout1900.overlaps).toBe(0);

    // Screenshot 1: Overview (Design 5)
    await page.screenshot({ path: path.join(screenshotDir, "view-1-overview.png") });

    // Exercise Today / Change / Both disabled on greenfield
    expect(await page.locator('button[data-layer="today"]').isDisabled()).toBe(true);

    // Exercise Level 1 -> Level 4
    await page.click('button[data-level="1"]');
    await page.waitForTimeout(150);
    const level1Count = await page.locator(".ef-card-node").count();
    expect(level1Count).toBe(3); // 3 features only!
    await page.click('button[data-level="4"]');
    await page.waitForTimeout(200);

    // Exercise Search & Escape clear
    await page.fill(".ef-canvas-search-input", "Expense");
    await page.waitForTimeout(120);
    expect(await page.getByTestId("canvas-search-count").textContent()).toContain("/");
    await page.locator(".ef-canvas-search-input").press("Escape");
    await page.waitForTimeout(100);
    expect(await page.getByTestId("canvas-search-count").count()).toBe(0);

    // Exercise Minimap toggle
    expect(await page.locator(".react-flow__minimap").count()).toBe(1);
    await page.click('button[data-action="toggle-minimap"]');
    await page.waitForTimeout(100);
    expect(await page.locator(".react-flow__minimap").count()).toBe(0);
    await page.click('button[data-action="toggle-minimap"]');

    // Exercise Auto-arrange layout RPC
    await page.click('button[data-action="auto-arrange"]');
    await page.waitForTimeout(150);

    // 2. Focus View + Node Inspector (Design 1): click Expense Ledger
    await page.locator('.ef-card-node[data-node-id="F-ExpenseLedger"]').click();
    await page.waitForSelector('[data-testid="canvas-node-inspector"]', { timeout: 5_000 });
    await page.waitForTimeout(300);
    expect(await page.locator(".ef-canvas-root").getAttribute("data-view-mode")).toBe("focus");
    expect(await page.locator('button[data-action="view-code"]').isDisabled()).toBe(true);

    // Ask EF Harness & Explain Impact & Change Feature modal
    await page.click('button[data-action="ask-node"]');
    await page.waitForSelector('[data-testid="inspector-ask-reply"]', { timeout: 5_000 });
    // The box appears first with "Asking EF Harness…"; the reply replaces it, later on a slow computer.
    await expect.poll(() => page.getByTestId("inspector-ask-reply").textContent(), { timeout: 5_000 }).toContain("IndexedDB");

    await page.click('button[data-action="explain-impact"]');
    await page.waitForSelector('[data-testid="inspector-impact-result"]', { timeout: 5_000 });

    // Screenshot 2: Focus + Inspector (Design 1)
    await page.screenshot({ path: path.join(screenshotDir, "view-2-focus-inspector.png") });

    await page.click('button[data-action="change-node"]');
    await page.waitForSelector('[data-testid="canvas-mutation-modal"]', { timeout: 5_000 });
    await page.fill('[data-testid="canvas-mutation-modal"] textarea', "Support recurring expenses");
    await page.click('button[data-action="confirm-mutation"]');
    await page.waitForTimeout(150);

    // Escape returns to overview
    await page.keyboard.press("Escape");
    await page.waitForTimeout(250);
    expect(await page.locator(".ef-canvas-root").getAttribute("data-view-mode")).toBe("overview");

    // 3. Decisions View (Design 2)
    await page.click('button[data-filter="conflicts"]');
    await page.waitForSelector('[data-testid="canvas-decisions-banner"]', { timeout: 5_000 });
    await page.waitForTimeout(300);
    expect(await page.getByTestId("canvas-decisions-banner").textContent()).toContain("1 conflict");
    expect(await page.getByTestId("canvas-decisions-banner").textContent()).toContain("1 open decision");
    await page.screenshot({ path: path.join(screenshotDir, "view-3-decisions.png") });

    await page.click('button[data-filter="all"]');
    await page.waitForTimeout(250);

    // 4. Data Flow View (Design 3)
    await page.locator('[data-diagram-thumb="diagram:data_flow"]').click();
    await page.waitForSelector('[data-testid="data-flow-user-interactions"]', { timeout: 5_000 });
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(screenshotDir, "view-4-data-flow.png") });

    // Return via breadcrumb
    await page.click('[data-testid="canvas-back-overview"]');
    await page.waitForTimeout(250);

    // 5. Context View (Design 4)
    await page.locator('[data-diagram-thumb="diagram:context"]').click();
    await page.waitForSelector('[data-testid="context-diagram-overlays"]', { timeout: 5_000 });
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(screenshotDir, "view-5-context.png") });

    await page.click('[data-testid="canvas-back-overview"]');
    await page.waitForTimeout(250);

    // 6. Responsive checks at 1100px and 600px (no sideways scroll, sidebar collapses)
    await page.setViewportSize({ width: 1050, height: 860 });
    await page.waitForTimeout(200);
    expect(await page.locator(".ef-canvas-root").getAttribute("data-layout")).toBe("medium");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);

    await page.setViewportSize({ width: 600, height: 900 });
    await page.waitForTimeout(250);
    expect(await page.locator(".ef-canvas-root").getAttribute("data-layout")).toBe("narrow");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
    await page.screenshot({ path: path.join(screenshotDir, "view-6-narrow-600.png") });

    // 7. Light theme check
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.evaluate(() => {
      window.postMessage({ type: "ef-theme", theme: "light" }, "*");
    });
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(screenshotDir, "view-7-light-theme.png") });

    // Verify all expected RPCs were sent with real arguments
    const rpcMethods = await page.evaluate(() => {
      const calls = (window as unknown as { __efRpcCalls: Array<{ method: string }> }).__efRpcCalls;
      return calls.map((c) => c.method);
    });
    expect(rpcMethods).toContain("canvas.architecture.snapshot");
    expect(rpcMethods).toContain("canvas.layout.clearUnpinned");
    expect(rpcMethods).toContain("canvas.intent.ask");
    expect(rpcMethods).toContain("canvas.intent.impact");
    expect(rpcMethods).toContain("canvas.intent.reopen");
    expect(pageErrors).toEqual([]);

    await context.close();
  }, 60_000);
});
