// covers: AREA-STEER — message router resumes at the unfinished clause after a crash (real state file, reopened)
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  cleanupRouters,
  openRouters,
  tempDirs,
  focus,
  harness,
  seedKitchen,
  message,
} from "./message-router.support.js";

afterEach(() => cleanupRouters());

describe("message router crash restart", () => {
  it("resumes at the unfinished clause after a crash and does not repeat the stop", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ef-router-"));
    tempDirs.push(dir);
    const stateDbPath = join(dir, "state.db");
    const first = harness({ stateDbPath });
    seedKitchen(first.router);
    first.dispatch.editExisting = async () => {
      throw new Error("injected crash");
    };
    await expect(
      first.router.submit(
        message({
          messageId: "crash",
          text: "Stop the build and change the cutoff to 10:30, also how much have we spent?",
        }),
      ),
    ).rejects.toThrow(/injected crash/);
    expect(first.kernel.calls.map((call) => call.op)).toEqual(["stop"]);
    expect(first.dispatch.calls.filter((call) => call.op === "read_only_query")).toEqual([]);
    first.router.close();
    openRouters.pop();
    const second = harness({ stateDbPath });
    seedKitchen(second.router);
    await second.router.resume();
    const receipt = second.router.receipt("crash");
    expect(receipt.status).toBe("DONE");
    expect(second.kernel.calls).toEqual([]);
    expect(second.dispatch.calls.map((call) => call.op)).toEqual(["edit_existing", "read_only_query"]);
  });
});
