// covers: AREA-LIFE — D3: a read-only database says why
import { describe, expect, it } from "vitest";
import { plainError } from "../../src/bootstrap/plain-error.js";

describe("a database that cannot be written", () => {
  it("names the other window, and leaves other errors alone", () => {
    expect(plainError("SqliteError: attempt to write a readonly database")).toContain("another EF window has it open, or its file is read-only");
    expect(plainError("disk full")).toBe("disk full");
  });
});
