import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createHarnessDaemon } from "../../src/bootstrap/daemon-server.js";
import { sessionTokenPath } from "../../src/bootstrap/paths.js";
import { readSessionToken } from "../../src/bootstrap/session-token.js";
import { PipeClient, tempProfile, uniquePipe } from "../bootstrap/support.js";
import { COMBINATION_EVENT_TYPES } from "../../src/rpc/combination-handlers.js";

function collectEventTypes(notes: readonly unknown[]): Set<string> {
  const types = new Set<string>();
  for (const note of notes) {
    if (!note || typeof note !== "object") continue;
    const record = note as { method?: unknown; params?: unknown };
    if (record.method === "events.batch" && record.params && typeof record.params === "object") {
      const batch = (record.params as { events?: unknown }).events;
      if (Array.isArray(batch)) {
        for (const ev of batch) {
          if (ev && typeof ev === "object" && typeof (ev as { type?: unknown }).type === "string") {
            types.add((ev as { type: string }).type);
          }
        }
      }
    }
  }
  return types;
}

describe("daemon combination RPC handlers (CB-24)", () => {
  it("executes all 11 combination.* RPCs and emits all 6 Channel-1 events over a real named pipe", async () => {
    const profile = tempProfile("combo-rpc");
    const pipe = uniquePipe("combo-rpc");
    const daemon = createHarnessDaemon({
      profileDir: profile,
      pipePath: pipe,
      daemonVersion: "0.0.0",
      sandboxTier: "C",
      idleMs: 60_000,
      handshakeMs: 5_000,
      simTask: false,
      simStepMs: 40,
      diffNote: "combo-test",
      largeDiffBytes: 0,
      probeOnStartup: false,
      autoTriggerPipeline: false,
    });
    await daemon.start();
    const client = await PipeClient.connect(pipe, readSessionToken(sessionTokenPath(profile)));

    try {
      await client.request("events.subscribe", { afterSeq: 0 });

      const startRes = (await client.request("combination.audit.start", {
        projectId: "proj-combo-1",
        findings: [
          {
            id: "F-001",
            category: "seam",
            severity: "blocker",
            title: "Missing barrel export",
            filePath: "packages/integrator/src/index.ts",
            line: 12,
            detail: "Export missing for Wave 6",
          },
        ],
      })) as { ok: boolean; runId: string; radar: unknown[]; findingsCount: number };

      expect(startRes.ok).toBe(true);
      expect(startRes.runId).toMatch(/^combo-/);
      expect(startRes.radar).toHaveLength(12);
      expect(startRes.findingsCount).toBeGreaterThanOrEqual(1);

      const runId = startRes.runId;

      const statusRes = (await client.request("combination.run.status", { runId })) as {
        ok: boolean;
        run: { runId: string; status: string };
        counts: { unresolvedBlockers: number };
      };
      expect(statusRes.ok).toBe(true);
      expect(statusRes.run.status).toBe("auditing");
      expect(statusRes.counts.unresolvedBlockers).toBe(1);

      const findingsRes = (await client.request("combination.findings.list", {
        runId,
        severity: "blocker",
        resolved: false,
      })) as { ok: boolean; findings: { id: string }[] };
      expect(findingsRes.ok).toBe(true);
      expect(findingsRes.findings.some((f) => f.id === "F-001")).toBe(true);

      const planPath = path.join(profile, "combination_task.md");
      const planRes = (await client.request("combination.plan.generate", {
        runId,
        outputPath: planPath,
        chunks: [
          { id: "C01", title: "Contracts baseline", scopePaths: ["packages/shared-contracts"], dependsOn: [] },
          { id: "C02", title: "Daemon + UI", scopePaths: ["apps/daemon", "apps/renderer"], dependsOn: ["C01"] },
        ],
      })) as { ok: boolean; chunks: { id: string }[] };
      expect(planRes.ok).toBe(true);
      expect(planRes.chunks).toHaveLength(2);
      expect(fs.existsSync(planPath)).toBe(true);

      // Certification must fail while blocker F-001 is unresolved and chunks are incomplete.
      const prematureCert = (await client.request("combination.certify.launch", { runId })) as {
        ok: boolean;
        certified: boolean;
        unmetRequirements: string[];
      };
      expect(prematureCert.ok).toBe(false);
      expect(prematureCert.certified).toBe(false);
      expect(prematureCert.unmetRequirements.length).toBeGreaterThanOrEqual(2);

      const resolveRes = (await client.request("combination.blocker.resolve", {
        runId,
        findingId: "F-001",
        resolution: "Barrel export wired",
      })) as { ok: boolean; finding: { id: string; resolved: boolean } };
      expect(resolveRes.ok).toBe(true);
      expect(resolveRes.finding.resolved).toBe(true);

      const waveStartRes = (await client.request("combination.wave.start", {
        runId,
        chunkId: "C01",
        complete: false,
        tier0TokensSaved: 1500,
        llmTokensUsed: 0,
      })) as { ok: boolean; status: string; activeChunkId: string | null };
      expect(waveStartRes.ok).toBe(true);
      expect(waveStartRes.status).toBe("running");
      expect(waveStartRes.activeChunkId).toBe("C01");

      const pauseRes = (await client.request("combination.wave.pause", {
        runId,
        reason: "Checkpoint pause",
      })) as { ok: boolean; status: string };
      expect(pauseRes.ok).toBe(true);
      expect(pauseRes.status).toBe("paused");

      // Complete both chunks
      await client.request("combination.wave.start", { runId, chunkId: "C01", complete: true, tier0TokensSaved: 800 });
      const finalWave = (await client.request("combination.wave.start", {
        runId,
        chunkId: "C02",
        complete: true,
        tier0TokensSaved: 900,
        llmTokensUsed: 250,
      })) as { ok: boolean; status: string; completedChunks: number };
      expect(finalWave.status).toBe("completed");
      expect(finalWave.completedChunks).toBe(2);

      const ledgerRes = (await client.request("combination.ledger.get", { runId })) as {
        ok: boolean;
        tier0TokensSaved: number;
        llmTokensUsed: number;
        completedCount: number;
        totalCount: number;
      };
      expect(ledgerRes.ok).toBe(true);
      expect(ledgerRes.completedCount).toBe(2);
      expect(ledgerRes.totalCount).toBe(2);
      expect(ledgerRes.tier0TokensSaved).toBe(3200);
      expect(ledgerRes.llmTokensUsed).toBe(250);

      const logRes = (await client.request("combination.log.tail", { runId, limit: 20 })) as {
        ok: boolean;
        entries: { message: string }[];
      };
      expect(logRes.ok).toBe(true);
      expect(logRes.entries.length).toBeGreaterThanOrEqual(5);

      const handoffPath = path.join(profile, "handoff.json");
      const handoffRes = (await client.request("combination.handoff.export", {
        runId,
        exportPath: handoffPath,
      })) as { ok: boolean; handoff: { handoffId: string; sha256: string } };
      expect(handoffRes.ok).toBe(true);
      expect(handoffRes.handoff.sha256).toMatch(/^[a-f0-9]{64}$/);
      expect(fs.existsSync(handoffPath)).toBe(true);

      const certRes = (await client.request("combination.certify.launch", { runId })) as {
        ok: boolean;
        certified: boolean;
        certificate: { certificateId: string; digestSha256: string } | null;
      };
      expect(certRes.ok).toBe(true);
      expect(certRes.certified).toBe(true);
      expect(certRes.certificate?.digestSha256).toMatch(/^[a-f0-9]{64}$/);

      // Allow any final outbox flush
      await new Promise((r) => setTimeout(r, 50));
      const seenTypes = collectEventTypes(client.notifications());
      for (const expectedType of COMBINATION_EVENT_TYPES) {
        expect(seenTypes.has(expectedType)).toBe(true);
      }
    } finally {
      client.close();
      await daemon.shutdown("test");
    }
  }, 30_000);
});
