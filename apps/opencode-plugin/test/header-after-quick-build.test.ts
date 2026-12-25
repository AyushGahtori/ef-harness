/** A build that parks within seconds: the header must not keep the answer it reused from while the build was running. */
import { describe, expect, it, vi } from "vitest";
import type { HarnessdClient } from "../src/server/harnessd/client.js";
import { DiscoveryFlow } from "../src/server/discovery-controls.js";
import { createRpcHandlers, type RpcHandlerPorts } from "../src/server/rpc-handlers.js";

const noopLog = () => undefined;

/** A header whose summary reads as whatever `phase` answers. */
function header(phase: () => Promise<string>) {
  const client = {
    connected: true,
    sequence: 1,
    projectScope: null,
    call: vi.fn(async (method: string) => {
      if (method === "projects.summary") return { projects: [{ projectId: "p1", phase: await phase() }] };
      if (method === "budget.status") return { spentMicroUsd: 0 };
      return {};
    }),
    on: vi.fn(),
    off: vi.fn(),
    registerHost: vi.fn(),
  } as unknown as HarnessdClient;
  const ports = {
    client,
    projects: { projectId: "p1", project: { title: "App", phase: "building" }, sessionIDs: new Set<string>(), lookup: async () => undefined },
    log: noopLog,
    directory: "C:/work/app",
    ensureProject: async () => ({}),
    backend: () => ({ state: "ready", attempt: 1, maxAutoAttempts: 3, reason: null, code: null, nextRetryAt: null, autoRetry: true }),
    discovery: new DiscoveryFlow({ client, log: noopLog }),
  } as unknown as RpcHandlerPorts;
  return createRpcHandlers(ports);
}

describe("the header after the project's state moved", () => {
  it("reads the new phase at once, not the reused summary", async () => {
    let phase = "building";
    const handlers = header(async () => phase);
    expect((await handlers.status()).phase).toBe("building");
    phase = "paused";
    handlers.projectMoved();
    expect((await handlers.status()).phase).toBe("paused");
  });

  it("does not keep a summary that was being read while the state moved", async () => {
    let answer: (phase: string) => void = () => undefined;
    let held = true;
    const handlers = header(() =>
      held ? new Promise<string>((resolve) => (answer = resolve)) : Promise.resolve("paused"),
    );
    const first = handlers.status();
    await new Promise((resolve) => setTimeout(resolve, 20));
    handlers.projectMoved();
    held = false;
    answer("building");
    await first;
    expect((await handlers.status()).phase).toBe("paused");
  });
});
