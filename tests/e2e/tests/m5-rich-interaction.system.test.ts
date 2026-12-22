// covers: AREA-DAEMON-FEAT — M5 rich interaction: live snapshot RPCs, brownfield scan on project.open (real git), CAS attachments, dictation and point-to-fix RPCs over a real pipe
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { FrameCodec } from "../../../apps/daemon/src/bootstrap/frame-codec.js";
import { HarnessDaemon } from "../../../apps/daemon/src/bootstrap/daemon-server.js";
import { JSON_RPC_CHANNEL } from "../../../apps/daemon/src/bootstrap/constants.js";
import { LivePreloadPort, snapshotFromDaemonResult } from "../../../apps/renderer/src/app/live-port.js";
import { preserveKeys } from "../../../apps/renderer/src/app/paint-plan.js";
import { previewSurface } from "../../../apps/renderer/src/preview/host/preview-surface.js";
import { ManualClock } from "../../../apps/renderer/src/shell/clock.js";
import { BoardDaemonStore, createDaemonSnapshot } from "../../../apps/renderer/src/shell/daemon-store.js";
import { MemoryLatencySink, MemoryPressureHysteresis } from "../../../apps/renderer/src/shell/ports.js";
import { MemoryPreferenceStore } from "../../../apps/renderer/src/shell/preferences.js";
import { SingleAppShell } from "../../../apps/renderer/src/shell/shell.js";
import { createDaemonCanvasSlot } from "../../../apps/renderer/src/canvas/graph/index.js";
import { BoardCockpitView } from "../../../apps/renderer/src/cockpit/board/board-cockpit-view.js";
import { createElement } from "react";

function uniquePipe(label: string): string {
  return `\\\\.\\pipe\\ef-m5-${label}-${process.pid}-${Math.random().toString(16).slice(2)}`;
}

async function connectAndAuth(pipePath: string, token: string): Promise<{
  request(method: string, params?: Record<string, unknown>): Promise<Record<string, unknown>>;
  close(): void;
}> {
  const socket = net.createConnection(pipePath);
  await new Promise<void>((resolve, reject) => {
    socket.once("connect", resolve);
    socket.once("error", reject);
  });
  const codec = new FrameCodec();
  let nextId = 1;
  const pending = new Map<number, { resolve: (val: Record<string, unknown>) => void; reject: (err: Error) => void }>();

  socket.on("data", (chunk: Buffer) => {
    for (const frame of codec.push(chunk)) {
      if (frame.channel !== JSON_RPC_CHANNEL) continue;
      const msg = JSON.parse(Buffer.from(frame.payload).toString("utf8")) as Record<string, unknown>;
      if (typeof msg.id === "number") {
        const waiter = pending.get(msg.id);
        if (waiter) {
          pending.delete(msg.id);
          if ("error" in msg && msg.error) {
            waiter.reject(new Error(JSON.stringify(msg.error)));
          } else {
            waiter.resolve((msg.result ?? {}) as Record<string, unknown>);
          }
        }
      }
    }
  });

  const request = (method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> => {
    const id = nextId++;
    const body = Buffer.from(JSON.stringify({ jsonrpc: "2.0", id, method, params }), "utf8");
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      socket.write(FrameCodec.encodeJson(body));
    });
  };

  await request("session.hello", { token, protocol: "1.1", client: { name: "m5-test", version: "0" } });
  return {
    request,
    close() {
      socket.destroy();
    },
  };
}

class MemoryFramePort {
  sentFrames: Uint8Array[] = [];
  private listeners: Array<(event: { data?: unknown }) => void> = [];

  start(): void {
    return;
  }

  postMessage(message: unknown): void {
    if (typeof message === "string" && message.startsWith("bytes:")) {
      const raw = Buffer.from(message.slice("bytes:".length), "base64");
      this.sentFrames.push(new Uint8Array(raw));
    }
  }

  addEventListener(type: "message", listener: (event: { data?: unknown }) => void): void {
    if (type === "message") this.listeners.push(listener);
  }

  deliverStatusConnected(): void {
    for (const l of this.listeners) l({ data: { type: "status", status: "connected" } });
  }

  deliverJsonRpc(payload: Record<string, unknown>): void {
    const body = Buffer.from(JSON.stringify(payload), "utf8");
    const frame = FrameCodec.encodeJson(body);
    const encoded = `bytes:${frame.toString("base64")}`;
    for (const l of this.listeners) l({ data: encoded });
  }

  decodedSentRequests(): Array<{ id?: number; method?: string; params?: Record<string, unknown> }> {
    const codec = new FrameCodec();
    const out: Array<{ id?: number; method?: string; params?: Record<string, unknown> }> = [];
    for (const bytes of this.sentFrames) {
      for (const frame of codec.push(Buffer.from(bytes))) {
        if (frame.channel === JSON_RPC_CHANNEL) {
          out.push(JSON.parse(Buffer.from(frame.payload).toString("utf8")) as { id?: number; method?: string; params?: Record<string, unknown> });
        }
      }
    }
    return out;
  }
}

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn) await fn();
  }
});

describe("M5 rich interaction wiring", () => {
  it("replaces hardcoded CAPACITY, ENVIRONMENT, and LIVE_PREVIEW_URL with live snapshot + events and wires RPCs", () => {
    const port = new MemoryFramePort();
    let activityCount = 0;
    const live = new LivePreloadPort();
    live.onActivity = () => {
      activityCount += 1;
    };
    live.attach(port);
    const shell = new SingleAppShell({
      windowId: "main",
      clock: new ManualClock(),
      client: live,
      bridge: live,
      pressure: new MemoryPressureHysteresis(),
      heartbeatSink: new MemoryLatencySink(),
      preferences: new MemoryPreferenceStore(),
      initialSnapshot: createDaemonSnapshot({
        project: { id: "m1", name: "EF Harness", branch: "harness/integration" },
        streamEpoch: "1",
      }),
    });
    const boardStore = new BoardDaemonStore(shell.daemon.store);
    const officeBoard = BoardCockpitView.bindStore(boardStore, {
      inspector: { open() {} },
      actions: { perform() {} },
      health: { signalsFor: () => [] },
      theme: "light",
      viewportHeightPx: 800,
      overscanPx: 0,
    });
    const canvasSlot = createDaemonCanvasSlot(() => shell.daemon.store.view().architecture);
    shell.registerSlots({
      center: {
        office: {
          ownerTask: "Task 162",
          render: (model) =>
            createElement("section", {
              "data-surface": "office-view",
              dangerouslySetInnerHTML: {
                __html: `<div data-preserve-slot="office-pixi" data-governor-level="${model.governor.level}"></div>`,
              },
            }),
        },
        canvas: {
          ownerTask: "Task 153",
          render: () =>
            createElement("section", {
              "data-surface": "canvas",
              dangerouslySetInnerHTML: {
                __html: `${canvasSlot.render()}<div data-preserve-slot="canvas-flow"></div>`,
              },
            }),
        },
        preview: {
          ownerTask: "Task 160",
          render: (model) => {
            const surface = previewSurface({
              projectId: model.projectInfo?.projectId ?? model.project.id,
              runtime: model.runtime,
              previewUrl: model.previewUrl,
            });
            return createElement("section", {
              "data-surface": "app-preview",
              ...surface.attributes,
              dangerouslySetInnerHTML: { __html: surface.markup },
            });
          },
        },
      },
    });
    shell.stream.requestSnapshot();
    port.deliverStatusConnected();

    const snapshotPayload = {
      as_of_seq: 12,
      stream_epoch: "1",
      sections: {
        m1: { state: "BUILDING", live: true },
        project: {
          projectId: "proj-live-m5",
          workItemId: "WI-M5",
          workspaceDir: "C:/tmp/m5-repo",
          title: "Live M5 App",
          phase: "building",
          stateDbPath: "C:/tmp/m5-repo/state.db",
          turnCount: 1,
          hasActiveCard: false,
        },
        board: {
          revision: 3,
          capacity: {
            thinkingUsed: 4,
            thinkingCapacity: 12,
            runSlotsUsed: 2,
            runSlotsCapacity: 2,
            verifierRunSlots: 1,
            workerRunSlots: 1,
            runSlotQueueDepth: 0,
            mergeQueueIdle: true,
            mergeQueueDetail: "",
          },
          tasks: [],
        },
        preview: {
          state: "running",
          url: "http://127.0.0.1:43210/",
        },
      },
    };

    const parsed = snapshotFromDaemonResult(snapshotPayload);
    expect(parsed?.previewUrl).toBe("http://127.0.0.1:43210/");

    const sent = port.decodedSentRequests();
    const snapshotReq = sent.find((r) => r.method === "snapshot.get");
    expect(snapshotReq?.id).toBeTypeOf("number");
    port.deliverJsonRpc({ jsonrpc: "2.0", id: snapshotReq?.id, result: snapshotPayload });

    expect(live.snapshotApplied).toBe(true);
    expect(activityCount).toBeGreaterThan(0);
    expect(shell.daemon.store.boardView().capacity.thinkingUsed).toBe(4);
    expect(shell.daemon.store.boardView().capacity.runSlotsUsed).toBe(2);
    expect(officeBoard.snapshot().capacityHeader).toContain("4");
    expect(shell.daemon.store.view().projectInfo?.projectId).toBe("proj-live-m5");
    expect(shell.viewModel().previewUrl).toBe("http://127.0.0.1:43210/");

    shell.activate("tab-preview");
    const previewHtml = shell.renderHtml();
    expect(previewHtml).toContain('data-preview-url="http://127.0.0.1:43210/"');
    expect(previewHtml).toContain('data-preserve-slot="preview-webview"');
    expect(previewHtml).toContain('data-partition="persist:ef-preview-proj-live-m5"');

    shell.activate("tab-canvas");
    const canvasHtml = shell.renderHtml();
    expect(canvasHtml).toContain('data-preserve-slot="canvas-flow"');

    shell.activate("tab-office");
    const officeHtml = shell.renderHtml();
    expect(officeHtml).toContain('data-preserve-slot="office-pixi"');

    expect(
      preserveKeys('<div data-preserve-keep="canvas-flow"></div><div data-preserve-keep="office-pixi"></div>'),
    ).toEqual(["canvas-flow", "office-pixi"]);

    shell.activate("dictate");
    shell.sendPointToFix({
      instruction: "Fix primary button padding",
      target: "src/Button.tsx",
      selector: "button.primary",
      efSource: "src/Button.tsx:10:2",
    });

    const allMethods = port.decodedSentRequests().map((r) => r.method);
    expect(allMethods).toContain("composer.dictation.setRecording");
    expect(allMethods).toContain("preview.pointToFix");
  });

  it("reads an existing codebase opened in place, ingests attachments to CAS, and handles dictation + point-to-fix RPCs", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ef-m5-daemon-"));
    const profileDir = path.join(root, "profile");
    const repoDir = path.join(root, "existing-repo");
    fs.mkdirSync(path.join(repoDir, "src"), { recursive: true });
    fs.writeFileSync(
      path.join(repoDir, "package.json"),
      JSON.stringify({ name: "existing-app", dependencies: { react: "^19.0.0" } }),
    );
    fs.writeFileSync(path.join(repoDir, "src", "index.ts"), "export const hello = 'world';\n");

    const pipePath = uniquePipe("daemon");
    const daemon = new HarnessDaemon({
      profileDir,
      pipePath,
      daemonVersion: "0.0.0-test",
      sandboxTier: "restricted",
      idleMs: 60_000,
      handshakeMs: 5_000,
      simTask: false,
      simStepMs: 40,
      diffNote: "m5",
      largeDiffBytes: 0,
      probeOnStartup: false,
      autoTriggerPipeline: false,
    });
    cleanups.push(async () => {
      await daemon.shutdown("test");
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    });

    await daemon.start();
    const token = fs.readFileSync(path.join(profileDir, "session.token"), "utf8").trim();
    const client = await connectAndAuth(pipePath, token);
    cleanups.push(() => client.close());

    for (const args of [["init", "-q"], ["add", "-A"], ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "start"]]) {
      execFileSync("git", args, { cwd: repoDir, windowsHide: true });
    }
        const created = await client.request("project.create", { workspaceDir: repoDir, title: "existing app", inPlace: true });
    // Putting a project on the owner's own files reads them once, there and then.
    expect((created as { existingCode?: unknown }).existingCode).toBeDefined();

    const snap = await client.request("snapshot.get");
    const sections = snap.sections as Record<string, unknown>;
    const arch = sections.architecture as { revision?: { revisionId?: string; nodes?: unknown[] } | null };
    expect(arch.revision?.revisionId).toBe("brownfield-l0-init");
    expect((arch.revision?.nodes ?? []).length).toBeGreaterThanOrEqual(1);
    expect(sections.preview).toBeDefined();

    const rawAttachment = Buffer.from("M5 attachment payload for CAS verification", "utf8");
    const expectedHash = `sha256:${crypto.createHash("sha256").update(rawAttachment).digest("hex")}`;
    // No model key here: there is no reply, but the message and its attachment are kept.
    const sent = client.request("chat.send", {
      target: null,
      text: "Check attached spec",
      // What the plugin also sends; the attachment must be kept with these beside it.
      threadId: "ses-plugin",
      clauses: [],
      attachments: [
        {
          fileName: "spec-note.txt",
          mimeType: "text/plain",
          base64Data: rawAttachment.toString("base64"),
        },
      ],
    });
    await expect(sent).rejects.toThrow("Add a provider key");

    const globalDb = new DatabaseSync(path.join(profileDir, "global.db"));
    try {
      const bareHash = expectedHash.slice("sha256:".length);
      const casRow = globalDb.prepare("SELECT hash, bytes FROM cas_blobs WHERE hash = ?").get(bareHash) as
        | { hash: string; bytes: number }
        | undefined;
      expect(casRow?.hash).toBe(bareHash);
      expect(casRow?.bytes).toBe(rawAttachment.byteLength);
    } finally {
      globalDb.close();
    }

    const dictOn = await client.request("composer.dictation.setRecording", { active: true });
    expect(dictOn).toEqual({ accepted: true, active: true });
    const dictOff = await client.request("composer.dictation.setRecording", { active: false });
    expect(dictOff).toEqual({ accepted: true, active: false });

    const previewUrlRes = await client.request("preview.url");
    expect(previewUrlRes.state).toBe("idle");

    const ptfRes = await client.request("preview.pointToFix", {
      instruction: "Fix button contrast",
      target: "src/index.ts",
      selector: "button.cta",
    });
    expect(ptfRes.accepted).toBe(true);
  });
});
