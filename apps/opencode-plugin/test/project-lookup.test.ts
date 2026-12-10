import { describe, expect, it, vi } from "vitest";
import type { HarnessdClient } from "../src/server/harnessd/client.js";
import { ProjectMap } from "../src/server/project-map.js";

const row = { projectId: "proj-1", workItemId: "w", workspaceDir: "C:/work/app", title: "App", phase: "planning" };
const mapFor = (directory: string, rows: unknown[]) => {
  const call = vi.fn(async () => ({ projects: rows }));
  return { map: new ProjectMap({ call } as unknown as HarnessdClient, directory, () => {}), call };
};

describe("ProjectMap.lookup", () => {
  it("learns a registered folder's project without opening or switching it", async () => {
    const { map, call } = mapFor("C:/work/app", [row]);
    await map.lookup();
    expect(map.projectId).toBe("proj-1");
    expect(call.mock.calls.map((args) => (args as unknown[])[0])).toEqual(["projects.summary"]);
  });

  it("creates nothing for an unregistered folder", async () => {
    const { map, call } = mapFor("C:/work/other", [row]);
    await map.lookup();
    expect(map.projectId).toBeNull();
    expect(call).toHaveBeenCalledTimes(1);
  });
});
