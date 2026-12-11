import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { isTooBroadToScan } from "../src/l0-scan/scan-root.js";

describe("isTooBroadToScan", () => {
  const home = path.join(path.parse(os.homedir()).root, "Users", "someone");

  it("refuses the home folder, its parents and a drive root", () => {
    expect(isTooBroadToScan(home, home)).toBe(true);
    expect(isTooBroadToScan(path.dirname(home), home)).toBe(true);
    expect(isTooBroadToScan(path.parse(home).root, home)).toBe(true);
  });

  it("allows a project inside or beside the home folder", () => {
    expect(isTooBroadToScan(path.join(home, "Documents", "app"), home)).toBe(false);
    expect(isTooBroadToScan(path.join(path.dirname(home), "other"), home)).toBe(false);
  });
});
