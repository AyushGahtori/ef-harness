import { describe, expect, it } from "vitest";
import { needsYouFor } from "../src/server/needs-you.js";

describe("needs-you: a shell ask from a build is a notice the user can act on", () => {
  it("turns a permission card into a permission_request notice keyed by its request id", () => {
    const notice = needsYouFor({
      type: "build.permission_requested",
      payload: { requestId: "call-1", tool: "shell", detail: "git push origin main", attemptId: "attempt-1" },
    } as never);
    expect(notice).toEqual({
      key: "permission:call-1",
      reason: "permission_request",
      text: "The build wants to run shell: git push origin main. Approve or deny it.",
    });
  });

  it("gives no notice for a permission card without a request id", () => {
    expect(needsYouFor({ type: "build.permission_requested", payload: { tool: "shell" } } as never)).toBeNull();
  });
});
