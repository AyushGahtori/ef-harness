import { describe, expect, it } from "vitest";
import type { HarnessdClient } from "../src/server/harnessd/client.js";
import { ProjectMap } from "../src/server/project-map.js";

/** Only the user typing in a folder makes its project harnessd's foreground (BUG-033b): reads must not. */
const SUMMARY = { projectId: "p1", workspaceDir: "C:/work/app", title: "App", phase: "discovering" };

function registry() {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const client = {
    call: async (method: string, params: Record<string, unknown> = {}) => {
      calls.push({ method, params });
      if (method === "projects.summary") return { projects: [SUMMARY] };
      return {};
    },
  } as unknown as HarnessdClient;
  return { client, calls, methods: () => calls.map((call) => call.method) };
}

describe("ProjectMap foreground", () => {
  it("ensureKnown never sets the foreground, however often it runs", async () => {
    const { client, methods } = registry();
    const map = new ProjectMap(client, "C:/work/app", () => undefined);
    await map.ensureKnown();
    await map.ensureKnown();
    map.invalidate();
    await map.ensureKnown();
    expect(methods()).toContain("projects.summary");
    expect(methods()).not.toContain("projects.setForeground");
  });

  it("the user typing in the folder (ensureOpen) makes its project the foreground", async () => {
    const { client, calls } = registry();
    const map = new ProjectMap(client, "C:/work/app", () => undefined);
    await map.ensureOpen("s1");
    expect(calls.filter((call) => call.method === "projects.setForeground")).toEqual([{ method: "projects.setForeground", params: { projectId: "p1" } }]);
  });
});
