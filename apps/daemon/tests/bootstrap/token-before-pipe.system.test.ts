/** A client reads the token file, then connects. So the pipe must not answer while the file still holds the last run's token. */
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { tempDir } from "@ef-harness/test-kit";
import { bootInProcess, type InProcess } from "./in-process.js";

let daemon: InProcess | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  await daemon?.stop();
  daemon = undefined;
});

describe("a backend starting on a profile it used before", () => {
  it("has written its own token before its pipe listens", async () => {
    const profile = tempDir("token-order");
    const file = path.join(profile, "session.token");
    fs.writeFileSync(file, "the-token-of-the-run-before");
    const seen: string[] = [];
    const listen = net.Server.prototype.listen;
    vi.spyOn(net.Server.prototype, "listen").mockImplementation(function (this: net.Server, ...args: unknown[]) {
      seen.push(fs.readFileSync(file, "utf8").trim());
      return Reflect.apply(listen, this, args) as net.Server;
    });
    daemon = await bootInProcess({ profile });
    expect(seen.length).toBeGreaterThan(0);
    expect(seen[0]).toBe(daemon.token());
  });
});
