// covers: AREA-EXEC — @ef-harness/worker-loop: publishes a stable package identity
import { describe, expect, it } from "vitest";
import { layer, packageName } from "../src/index.js";

describe("@ef-harness/worker-loop", () => {
  it("publishes a stable package identity", () => {
    expect(packageName).toBe("@ef-harness/worker-loop");
    expect(layer).toBe(2);
  });
});
