// covers: AREA-PERM — permission answer rpc: an unauthenticated answer is refused, an answer settles the ask
import { inProcessDaemon } from "@ef-harness/test-kit";
import { describe, expect, it } from "vitest";
import { parsePermissionAnswer } from "../../src/execution/permission-relay.js";
import { PipeClient, rawCall } from "./pipe-client.js";

describe("build.permissionAnswer parameters", () => {
  it("accepts an allow or deny answer for a named attempt and request", () => {
    expect(parsePermissionAnswer({ attemptId: "attempt-1", requestId: "call-1", decision: "allow" })).toEqual({
      attemptId: "attempt-1",
      requestId: "call-1",
      decision: "allow",
    });
    expect(parsePermissionAnswer({ attemptId: "attempt-1", requestId: "call-1", decision: "deny" }).decision).toBe("deny");
  });

  it("refuses a missing attempt, a missing request, and a decision other than allow or deny", () => {
    expect(() => parsePermissionAnswer({ requestId: "call-1", decision: "allow" })).toThrow("needs attemptId");
    expect(() => parsePermissionAnswer({ attemptId: "attempt-1", decision: "allow" })).toThrow("needs requestId");
    expect(() => parsePermissionAnswer({ attemptId: "attempt-1", requestId: "call-1", decision: "always" })).toThrow(
      'decision must be "allow" or "deny"',
    );
    expect(() => parsePermissionAnswer({ attemptId: "attempt-1", requestId: "call-1" })).toThrow('decision must be "allow" or "deny"');
  });
});

describe("build.permissionAnswer over the daemon RPC", () => {
  it("refuses a bad decision value before reaching the coordinator", async () => {
    const d = await inProcessDaemon({ simTask: true });
    try {
      await d.hello();
      await expect(
        d.call("build.permissionAnswer", { attemptId: "attempt-1", requestId: "call-1", decision: "maybe" }),
      ).rejects.toThrow(/decision must be "allow" or "deny"/);
    } finally {
      await d.close();
    }
  });

  it("refuses an answer for an attempt with no live permission relay (unknown attempt)", async () => {
    const d = await inProcessDaemon({ simTask: true });
    try {
      await d.hello();
      await expect(
        d.call("build.permissionAnswer", { attemptId: "no-such-attempt", requestId: "call-1", decision: "allow" }),
      ).rejects.toThrow(/no live permission relay for attempt no-such-attempt/);
    } finally {
      await d.close();
    }
  });
});

describe("build.permissionAnswer needs the session token", () => {
  it("refuses the call before session.hello, and refuses a wrong token at hello", async () => {
    const d = await inProcessDaemon({ simTask: true });
    try {
      const reply = (await rawCall(d.pipePath, {
        jsonrpc: "2.0",
        id: 1,
        method: "build.permissionAnswer",
        params: { attemptId: "a", requestId: "r", decision: "allow" },
      })) as { error?: { message?: string } } | undefined;
      expect(reply?.error?.message).toBe("unauthorized");
      await expect(PipeClient.connect(d.pipePath, "not-the-session-token")).rejects.toThrow(/unauthorized/);
    } finally {
      await d.close();
    }
  });
});
