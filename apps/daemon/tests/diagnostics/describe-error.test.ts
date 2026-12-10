// covers: AREA-DAEMON-FEAT — diagnostics describes an error in plain words
import { describe, expect, it } from "vitest";
import { describeError } from "../../src/diagnostics/describe-error.js";

describe("describeError", () => {
  it("returns name, message and code, with secrets redacted", () => {
    const error = Object.assign(new TypeError("call failed: Authorization: sk-live-abcdef123456 was rejected"), { code: "E_AUTH" });
    const described = describeError(error);
    expect(described).toMatchObject({ name: "TypeError", code: "E_AUTH" });
    expect(described.message).not.toContain("sk-live-abcdef123456");
    expect(Object.keys(described)).not.toContain("stack");
  });

  it("describes non-error throws and unserialisable values without throwing", () => {
    expect(describeError("plain text")).toEqual({ name: "string", message: "plain text" });
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(describeError(cyclic).name).toBe("object");
  });
});
