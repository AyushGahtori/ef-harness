// covers: AREA-UI — a connection change counts only when the backend confirms it
import { describe, expect, it } from "vitest";
import { confirmedChange } from "../../src/dashboard/confirmed-change.js";

const reply = (value: unknown) => () => Promise.resolve(value);

describe("confirmed change", () => {
  it("is done when the backend says ok", async () => {
    expect(await confirmedChange(reply({ ok: true, id: "c1" }), "connections.remove", { id: "c1" })).toEqual({ ok: true });
  });

  it("is not done when the backend says no, says nothing, or the call fails", async () => {
    expect(await confirmedChange(reply({ ok: false }), "connections.remove", {})).toMatchObject({ ok: false });
    expect(await confirmedChange(reply(null), "connections.remove", {})).toMatchObject({ ok: false });
    const failing = () => Promise.reject(new Error("vault is locked"));
    expect(await confirmedChange(failing, "connections.remove", {})).toEqual({ ok: false, reason: "vault is locked" });
  });
});
