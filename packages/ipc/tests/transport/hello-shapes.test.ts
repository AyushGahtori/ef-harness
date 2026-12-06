import { describe, expect, it } from "vitest";
import { readHelloResult, readNotification } from "../../src/transport/index.js";

// Pure parsing tests. The behaviour against the real harnessd (hello handshake and events.batch delivery)
// is asserted by apps/opencode-plugin/test/pipe-client.live.test.ts, which starts the real daemon.
describe("session.hello result shapes", () => {
  it("accepts harnessd's list of feature tags", () => {
    const result = readHelloResult({
      daemonVersion: "0.0.0",
      protocol: "1.1",
      pid: 4242,
      capabilities: ["m1", "events", "diff", "build.stop"],
    });
    expect(result?.features).toEqual(["m1", "events", "diff", "build.stop"]);
    expect(result?.pid).toBe(4242);
    expect(result?.capabilities.currentProtocol).toBe("1.1");
  });

  it("still accepts the transport server's object of limits", () => {
    const result = readHelloResult({
      daemonVersion: "0.0.0",
      protocol: "1.0",
      capabilities: { maxJsonBytes: 1024, maxBinaryChunkBytes: 2048 },
    });
    expect(result?.features).toEqual([]);
    expect(result?.capabilities.maxJsonBytes).toBe(1024);
  });

  it("rejects a missing or malformed capabilities field and a list of non-strings", () => {
    expect(readHelloResult({ daemonVersion: "0", protocol: "1.1" })).toBeUndefined();
    expect(readHelloResult({ daemonVersion: "0", protocol: "1.1", capabilities: "x" })).toBeUndefined();
    expect(readHelloResult({ daemonVersion: "0", protocol: "1.1", capabilities: [1, "a"] })).toBeUndefined();
    expect(readHelloResult({ daemonVersion: "0", protocol: "9.9", capabilities: [] })).toBeUndefined();
  });
});

describe("server notifications", () => {
  it("reads an id-less method call as a notification", () => {
    expect(readNotification({ jsonrpc: "2.0", method: "events.batch", params: { events: [] } })).toEqual({
      method: "events.batch",
      params: { events: [] },
    });
  });

  it("does not treat a response or a request as a notification", () => {
    expect(readNotification({ jsonrpc: "2.0", id: 1, result: {} })).toBeUndefined();
    expect(readNotification({ jsonrpc: "2.0", id: 2, method: "x", params: {} })).toBeUndefined();
    expect(readNotification({ jsonrpc: "2.0", method: "" })).toBeUndefined();
  });
});
