/** A status read that was overtaken must not come in last and put the header back to the old state. */
import { describe, expect, it } from "vitest";
import { createStatusReuse } from "../src/server/status-reuse.js";

describe("status reads that overtake each other", () => {
  it("gives the older asker the newer answer", async () => {
    const finish: ((phase: string) => void)[] = [];
    const reuse = createStatusReuse(
      () => new Promise<{ phase: string; busy?: boolean }>((resolve) => finish.push((phase) => resolve({ phase }))),
      () => 0,
    );
    const older = reuse.get();
    reuse.changed();
    const newer = reuse.get();
    finish[1]!("paused");
    finish[0]!("plan_preview");
    expect((await newer).phase).toBe("paused");
    expect((await older).phase).toBe("paused");
  });
});
