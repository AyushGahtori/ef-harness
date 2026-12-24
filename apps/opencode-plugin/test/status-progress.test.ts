// covers: AREA-STEER — /status shows how far the build is
import { describe, expect, it } from "vitest";
import { statusText } from "../src/server/commands.js";

describe("/status during a build", () => {
  it("prints the daemon's progress line", async () => {
    const statusLine = "The build is running. 3 tasks are done, 1 is being worked on. Now: \"Save button\". Spent so far: $0.10.";
    const client = {
      call: async () => ({ sections: { project: { title: "To-Do", phase: "building" }, steering: { statusLine } } }),
    } as never;
    expect(await statusText(client)).toContain(statusLine);
  });
});
