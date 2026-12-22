// covers: AREA-PROJECT — D3: a project another window holds says so, and "Use it here" opens it again for writing
import { describe, expect, it } from "vitest";
import { ProjectRuntimeManager } from "../../src/project/project-runtime.js";

function manager() {
  const open = (mode: string) => ({ stateDb: { mode, getOwner: () => ({ pid: 1234, acquiredAt: 0 }) } });
  const handles = new Map([["p", open("readonly")]]);
  let released = false;
  const self = Object.assign(Object.create(ProjectRuntimeManager.prototype) as ProjectRuntimeManager, {
    openHandles: handles,
    closeProject: () => handles.delete("p"),
    setForeground: async () => void handles.set("p", open(released ? "readwrite" : "readonly")),
  });
  return { self, release: () => (released = true) };
}

describe("a project open somewhere else", () => {
  it("names the window, stays read-only while it holds it, and writes once it lets go", async () => {
    const { self, release } = manager();
    expect(self.writeState("p")).toMatchObject({ writable: false, ownerPid: 1234 });
    expect(self.writeState("p").message).toContain("process 1234");
    expect((await self.useHere("p")).writable).toBe(false);
    release();
    expect(await self.useHere("p")).toEqual({ writable: true, ownerPid: null, message: null });
  });
});
