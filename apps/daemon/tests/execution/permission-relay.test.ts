// covers: AREA-PERM — an ask emits one permission card
// covers: AREA-PERM — an allow answer is sent to the adapter for that request
// covers: AREA-PERM — a deny answer is sent as deny
// covers: AREA-PERM — an answer for a request that is not pending is refused
// covers: AREA-PERM — a request the adapter decided by itself does not raise a card
import { describe, expect, it } from "vitest";
import { PermissionRelay, type PermissionCard, type RelayAdapter, type RelayEvent } from "../../src/execution/permission-relay.js";

/** A fake adapter: the test appends the events an OpenCode turn would produce and records each respondPermission. */
function fakeAdapter() {
  const events: RelayEvent[] = [];
  const answers: { sessionId: string; requestId: string; decision: string }[] = [];
  const adapter: RelayAdapter = {
    inspect: () => ({ events }),
    respondPermission: async (sessionId, requestId, decision) => {
      answers.push({ sessionId, requestId, decision });
      events.push({ type: "permission_decided", requestId });
      return { requestId, decision };
    },
  };
  return { adapter, events, answers };
}

function relayWith(adapter: RelayAdapter) {
  const cards: PermissionCard[] = [];
  const relay = new PermissionRelay({
    adapter,
    sessionId: "ses_1",
    attemptId: "attempt-1",
    taskId: "task-1",
    emit: (card) => cards.push(card),
    now: () => 1_000,
  });
  return { relay, cards };
}

describe("permission relay: a shell ask becomes a card and the user's answer reaches respondPermission", () => {
  it("emits one card for the ask, and an allow answer is sent to the adapter for that request", async () => {
    const { adapter, events, answers } = fakeAdapter();
    const { relay, cards } = relayWith(adapter);

    events.push({ type: "permission_requested", requestId: "call-1", tool: "shell", detail: "git push origin main" });
    relay.poll();
    relay.poll();

    expect(cards).toEqual([
      {
        attemptId: "attempt-1",
        taskId: "task-1",
        requestId: "call-1",
        tool: "shell",
        detail: "git push origin main",
        requestedAt: 1_000,
      },
    ]);
    expect(relay.pendingCards().map((card) => card.requestId)).toEqual(["call-1"]);

    const answered = await relay.answer("call-1", "allow");
    expect(answered).toEqual({ requestId: "call-1", decision: "allow" });
    expect(answers).toEqual([{ sessionId: "ses_1", requestId: "call-1", decision: "allow" }]);
    expect(relay.pendingCards()).toEqual([]);
  });

  it("sends a deny answer as deny", async () => {
    const { adapter, events, answers } = fakeAdapter();
    const { relay } = relayWith(adapter);
    events.push({ type: "permission_requested", requestId: "call-2", tool: "shell", detail: "npm publish" });
    relay.poll();
    await relay.answer("call-2", "deny");
    expect(answers).toEqual([{ sessionId: "ses_1", requestId: "call-2", decision: "deny" }]);
  });

  it("refuses an answer for a request that is not pending (never raised, or already answered)", async () => {
    const { adapter, events, answers } = fakeAdapter();
    const { relay } = relayWith(adapter);
    await expect(relay.answer("no-such-call", "allow")).rejects.toMatchObject({ code: "unknown_permission_request" });

    events.push({ type: "permission_requested", requestId: "call-3", tool: "shell" });
    relay.poll();
    await relay.answer("call-3", "allow");
    await expect(relay.answer("call-3", "allow")).rejects.toMatchObject({ code: "unknown_permission_request" });
    expect(answers).toHaveLength(1);
  });

  it("does not raise a card for a request the adapter decided by itself", () => {
    const { adapter, events } = fakeAdapter();
    const { relay, cards } = relayWith(adapter);
    events.push({ type: "permission_requested", requestId: "edit-ok", tool: "edit" });
    events.push({ type: "permission_decided", requestId: "edit-ok" });
    relay.poll();
    expect(cards).toEqual([]);
    expect(relay.pendingCards()).toEqual([]);
  });
});
