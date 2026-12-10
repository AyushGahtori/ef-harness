// covers: AREA-DAEMON — a pipe name that lost one leading backslash (`\.\pipe\<name>`) is restored to `\\.\pipe\<name>` with a warning; any other value that is not a named pipe is still refused
import { describe, expect, it } from "vitest";
import { defaultPipePath } from "../../src/bootstrap/paths.js";

describe("defaultPipePath on Windows", () => {
  it("restores a single leading backslash, and says so once", () => {
    const warnings: string[] = [];
    const pipe = defaultPipePath({ EF_HARNESS_PIPE: "\\.\\pipe\\efharness-dev-Ayush" }, "win32", (message) => warnings.push(message));
    expect(pipe).toBe("\\\\.\\pipe\\efharness-dev-Ayush");
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("\\\\.\\pipe\\efharness-dev-Ayush");
  });

  it("restores the prefix whatever the case of `pipe`", () => {
    const warnings: string[] = [];
    expect(defaultPipePath({ EF_HARNESS_PIPE: "\\.\\PIPE\\ef-listen" }, "win32", (message) => warnings.push(message))).toBe("\\\\.\\PIPE\\ef-listen");
    expect(warnings).toHaveLength(1);
  });

  it("leaves a correct named pipe alone, with no warning", () => {
    const warnings: string[] = [];
    expect(defaultPipePath({ EF_HARNESS_PIPE: "\\\\.\\pipe\\ef-listen-test" }, "win32", (message) => warnings.push(message))).toBe("\\\\.\\pipe\\ef-listen-test");
    expect(warnings).toEqual([]);
  });

  it("still refuses a file path, and does not restore anything from it", () => {
    const warnings: string[] = [];
    expect(() => defaultPipePath({ EF_HARNESS_PIPE: "C:\\Users\\Ada\\AppData\\Local\\Temp\\efh-embed-1.sock" }, "win32", (message) => warnings.push(message))).toThrow(
      /must be a Windows named pipe/,
    );
    expect(warnings).toEqual([]);
  });

  it("still refuses a single backslash followed by something other than `.\\pipe\\`", () => {
    expect(() => defaultPipePath({ EF_HARNESS_PIPE: "\\.\\mailslot\\x" }, "win32")).toThrow(/must be a Windows named pipe/);
    expect(() => defaultPipePath({ EF_HARNESS_PIPE: "\\pipe\\x" }, "win32")).toThrow(/must be a Windows named pipe/);
  });

  it("does not touch the path on other platforms", () => {
    const warnings: string[] = [];
    expect(defaultPipePath({ EF_HARNESS_PIPE: "\\.\\pipe\\x" }, "linux", (message) => warnings.push(message))).toBe("\\.\\pipe\\x");
    expect(warnings).toEqual([]);
  });
});
