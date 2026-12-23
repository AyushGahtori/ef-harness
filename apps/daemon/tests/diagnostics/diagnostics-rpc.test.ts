// covers: EF Center plan B8 — real checks, a readable log without secrets, and a bundle that exists on disk
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { logTail, saveBundle, selfCheck, type DiagnosticsContext, type SavedBundle, type ShownBundle } from "../../src/diagnostics/diagnostics-rpc.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function context(lines: readonly string[]): DiagnosticsContext {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ef-diag-"));
  roots.push(root);
  const logFile = path.join(root, "logs", "harnessd.jsonl");
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  fs.writeFileSync(logFile, `${lines.join("\n")}\n`);
  return {
    profileDir: root,
    logFile,
    stateDbPath: path.join(root, "state.db"),
    globalDbPath: path.join(root, "global.db"),
    telemetryPath: path.join(root, "telemetry.db"),
    pipeRoundTrip: async () => null,
    appVersion: "1.2.3",
    token: "daemon-token-abcdef123456",
  };
}

const LINES = [
  JSON.stringify({ ts: 1, level: "info", msg: "startup.begin", pid: 1 }),
  JSON.stringify({ ts: 2, level: "warn", msg: "loop.stall", message: "max 900 ms" }),
  JSON.stringify({ ts: 3, level: "error", msg: "model failed", key: "sk-abcdefghijklmnop", auth: "daemon-token-abcdef123456" }),
  "not json at all",
];

describe("diagnostics log tail", () => {
  it("removes keys and the daemon token, and filters by level and text", () => {
    const ctx = context(LINES);
    const all = logTail(ctx, {});
    expect(all.lines).toHaveLength(4);
    const text = all.lines.map((line) => line.text).join("\n");
    expect(text).not.toContain("sk-abcdefghijklmnop");
    expect(text).not.toContain("daemon-token-abcdef123456");
    expect(logTail(ctx, { level: "warn" }).lines.map((line) => line.level)).toEqual(["warn", "error"]);
    expect(logTail(ctx, { level: "error" }).lines).toHaveLength(1);
    expect(logTail(ctx, { search: "STALL" }).lines.map((line) => line.at)).toEqual([2]);
  });

  it("is empty when there is no log yet", () => {
    const ctx = context([]);
    fs.rmSync(ctx.logFile);
    expect(logTail(ctx, {}).lines).toEqual([]);
  });
});

describe("diagnostics self-check", () => {
  it("reports each check with pass or fail, and a fix for every failure", async () => {
    const report = await selfCheck(context([]), {
      namedPipe: { roundTripMs: () => 3 },
      minGit: { version: () => null },
      dpapi: { unlock: () => ({ ok: true, detail: "ok" }) },
      disk: { freeBytes: () => ({ drive: "C:\\", freeBytes: 100 * 1024 ** 3 }) },
      leases: { leases: () => [] },
    });
    const byId = new Map(report.checks.map((check) => [check.id, check]));
    expect(byId.get("named-pipe-rtt")).toMatchObject({ status: "pass", name: "Connection to EF", fix: [] });
    expect(byId.get("mingit-version")).toMatchObject({ status: "fail", name: "Git" });
    expect(byId.get("sqlite-quick-check")?.status).toBe("fail");
    for (const check of report.checks) expect(check.fix.length > 0).toBe(check.status !== "pass");
    expect(report.startedAt).toBeLessThanOrEqual(report.checkedAt);
  });
});

describe("diagnostics bundle", () => {
  it("writes a zip to disk with the log in it and no secrets", async () => {
    const ctx = context(LINES);
    const saved = (await saveBundle(ctx, {})) as SavedBundle;
    expect(fs.existsSync(saved.path)).toBe(true);
    expect(saved.files.map((file) => file.name)).toContain("daemon-logs-redacted.txt");
    expect(saved.secretCount).toBe(0);
    const bytes = fs.readFileSync(saved.path).toString("latin1");
    expect(bytes).toContain("startup.begin");
    expect(bytes).not.toContain("sk-abcdefghijklmnop");
    expect(bytes).not.toContain("daemon-token-abcdef123456");
  });

  it("shows the health check and every file before anything is written, then saves exactly that", async () => {
    const ctx = context(LINES);
    const probes = { minGit: { version: () => "sk-abcdefghijklmnop daemon-token-abcdef123456" } };
    const seen = (await saveBundle(ctx, { preview: true }, probes)) as ShownBundle;
    expect(fs.existsSync(path.join(ctx.profileDir, "diagnostics"))).toBe(false);
    const byName = new Map(seen.files.map((file) => [file.name, file.text]));
    expect(byName.get("self-check.json")).toContain('"Git"');
    const all = seen.files.map((file) => file.text).join("\n");
    expect(all).not.toContain("sk-abcdefghijklmnop");
    expect(all).not.toContain("daemon-token-abcdef123456");
    fs.appendFileSync(ctx.logFile, `${JSON.stringify({ ts: 9, level: "info", msg: "added.later" })}\n`);
    const saved = (await saveBundle(ctx, { previewId: seen.previewId })) as SavedBundle;
    const bytes = fs.readFileSync(saved.path).toString("latin1");
    expect(bytes).toContain("self-check.json");
    expect(bytes).not.toContain("added.later");
    await expect(saveBundle(ctx, { previewId: "gone" })).rejects.toThrow(/preview is gone/);
  });
});
