import { describe, expect, it } from "vitest";
import { runStaticAudit } from "../../src/ast-scanners/engine.js";
import { createContext } from "./support.js";

describe("P0.2 CFG-aware exemptions and security-omission rules", () => {
  it("exempts cleanup catches in finally, new URL parse guards, ef-allow:swallow, and telemetry log-only catches", async () => {
    const content = `
      export function work(rawUrl: string, handle: { close(): void }) {
        let parsed: URL | null = null;
        try { parsed = new URL(rawUrl); } catch {}
        if (!parsed) return null;
        try {
          return parsed.hostname;
        } finally {
          try { handle.close(); } catch {}
        }
      }

      export function optionalCleanup() {
        try {
          doThing();
        } catch {
          // ef-allow:swallow(best-effort cache warmup)
        }
      }

      export function recordTelemetry(evt: string) {
        try {
          sendMetric(evt);
        } catch (err) {
          console.error(err);
        }
      }

      declare function doThing(): void;
      declare function sendMetric(evt: string): void;
    `;
    const report = await runStaticAudit({
      files: [{ path: "src/clean.ts", status: "A", content }],
      auditContext: createContext({ requireStructuredErrors: true }),
    });
    expect(report.hardFindings).toEqual([]);
  });

  it("still blocks genuine swallowed errors and unguarded empty catches", async () => {
    const content = `
      export function saveOrder() {
        try {
          persistOrder();
        } catch {}
      }
      declare function persistOrder(): void;
    `;
    const report = await runStaticAudit({
      files: [{ path: "src/order.ts", status: "A", content }],
      auditContext: createContext(),
    });
    expect(report.hardFindings.some((f) => f.ruleId === "swallowed-error")).toBe(true);
  });

  it("exempts disabled buttons and Radix/shadcn Trigger/Close asChild wrappers", async () => {
    const content = `
      export function Controls() {
        return (
          <div>
            <button type="button" disabled>Coming soon</button>
            <button type="button" aria-disabled="true">Locked</button>
            <DialogTrigger asChild>
              <button type="button">Open dialog</button>
            </DialogTrigger>
            <DialogClose asChild>
              <button type="button">Close</button>
            </DialogClose>
          </div>
        );
      }
      declare const DialogTrigger: any;
      declare const DialogClose: any;
    `;
    const report = await runStaticAudit({
      files: [{ path: "src/controls.tsx", status: "A", content }],
      auditContext: createContext(),
    });
    expect(report.hardFindings).toEqual([]);
  });

  it("catches SQL template interpolation, client-exposed secrets, and wildcard CORS with credentials", async () => {
    const content = `
      export function unsafe(db: { prepare(q: string): unknown }, id: string) {
        const key = process.env.NEXT_PUBLIC_JWT_SECRET;
        const cors = { origin: "*", credentials: true };
        const q = db.prepare(\`SELECT * FROM tasks WHERE id = '\${id}'\`);
        return { key, cors, q };
      }
    `;
    const report = await runStaticAudit({
      files: [{ path: "src/unsafe.ts", status: "A", content }],
      auditContext: createContext(),
    });
    const secFindings = report.hardFindings.filter((f) => f.ruleId === "security-omission");
    expect(secFindings).toHaveLength(3);
  });

  it("allows parameterized SQL queries, public publishable keys, and explicit CORS origins", async () => {
    const content = `
      export function safe(db: { prepare(q: string): { get(id: string): unknown } }, id: string) {
        const pub = process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY;
        const cors = { origin: "https://app.example.com", credentials: true };
        const q = db.prepare("SELECT * FROM tasks WHERE id = ?").get(id);
        return { pub, cors, q };
      }
    `;
    const report = await runStaticAudit({
      files: [{ path: "src/safe.ts", status: "A", content }],
      auditContext: createContext(),
    });
    expect(report.hardFindings).toEqual([]);
  });
});
