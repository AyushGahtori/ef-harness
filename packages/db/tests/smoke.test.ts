// covers: AREA-DB — @ef-harness/db
import { describe, expect, it } from "vitest";
import { layer, packageName } from "../src/index.js";

describe("@ef-harness/db", () => {
  it("publishes a stable package identity", () => {
    expect(packageName).toBe("@ef-harness/db");
    expect(layer).toBe(1);
  });
});
