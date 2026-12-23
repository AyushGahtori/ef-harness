// covers: AREA-LIFE — S4, S5: one unhandled error does not stop the backend, and newer data is named as such
import { describe, expect, it } from "vitest";
import { GlobalSchemaVersionError } from "../../../../packages/db/src/auxiliary-dbs/errors.js";
import { isFailedSpawnPipeError, REJECTION_LIMIT_PER_MINUTE, rejectionStopsDaemon } from "../../src/bootstrap/harnessd-main.js";

describe("an error nobody handled", () => {
  it("does not stop the backend once, and does when there is a flood or the database is damaged", () => {
    const recent: number[] = [];
    expect(rejectionStopsDaemon("Cannot read properties of undefined", recent, 1_000)).toBe(false);
    for (let n = 2; n < REJECTION_LIMIT_PER_MINUTE; n += 1) expect(rejectionStopsDaemon("again", recent, 1_000 + n)).toBe(false);
    expect(rejectionStopsDaemon("again", recent, 2_000)).toBe(true);
    // Spread over time, the same number is not a flood.
    expect(rejectionStopsDaemon("later", recent, 200_000)).toBe(false);
    expect(rejectionStopsDaemon("database disk image is malformed", [], 0)).toBe(true);
  });
});

describe("data from a newer EF", () => {
  it("says to update this copy", () => {
    expect(new GlobalSchemaVersionError(4, 2).message).toContain("made by a newer EF");
    expect(new GlobalSchemaVersionError(0, 2).message).not.toContain("newer EF");
  });
});

describe("a program that could not start", () => {
  it("does not stop the backend through its output pipe", () => {
    expect(isFailedSpawnPipeError(Object.assign(new Error("read ENOTCONN"), { code: "ENOTCONN", syscall: "read" }))).toBe(true);
    expect(isFailedSpawnPipeError(new Error("read ENOTCONN"))).toBe(false);
    expect(isFailedSpawnPipeError(Object.assign(new Error("x"), { code: "ENOENT", syscall: "read" }))).toBe(false);
  });
});
