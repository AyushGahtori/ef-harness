// covers: AREA-PLUGIN — the text the GUI shows for a failed call: the real message from an Error, an RPC/HTTP error shape or a body, never "[object Object]"
import { describe, expect, it } from "vitest";
import { errorText } from "../src/gui/error-text.js";

describe("errorText", () => {
  it("shows an Error's message", () => {
    expect(errorText(new Error("model key rejected"))).toBe("model key rejected");
  });

  it("reads the message of a plain object, nested data, and an error object", () => {
    expect(errorText({ message: "key rejected" })).toBe("key rejected");
    expect(errorText({ data: { message: "vault locked" } })).toBe("vault locked");
    expect(errorText({ error: { message: "bad provider" } })).toBe("bad provider");
    expect(errorText({ errors: [{ message: "first" }, { message: "second" }] })).toBe("first");
  });

  it("reads the error text out of an HTTP body", () => {
    expect(errorText('{"error":"harnessd refused the key"}')).toBe("harnessd refused the key");
    expect(errorText("plain body text")).toBe("plain body text");
  });

  it("shows an object without a message as JSON, not [object Object]", () => {
    const text = errorText({ name: "RpcError", code: 7 });
    expect(text).not.toContain("[object Object]");
    expect(text).toContain('"code":7');
  });

  it("never returns [object Object], even for a class instance with no message", () => {
    class Opaque {
      readonly kind = "opaque";
    }
    expect(errorText(new Opaque())).not.toContain("[object Object]");
  });

  it("uses the fallback for nothing usable, and survives a circular object", () => {
    expect(errorText(undefined)).toBe("unknown error");
    expect(errorText(null, "no reason given")).toBe("no reason given");
    expect(errorText({})).toBe("unknown error");
    const circular: Record<string, unknown> = { name: "loop" };
    circular.self = circular;
    expect(errorText(circular)).toBe("unknown error");
  });

  it("shortens a very long object", () => {
    const text = errorText({ name: "big", payload: "x".repeat(1000) });
    expect(text.length).toBeLessThanOrEqual(204);
    expect(text.endsWith("...")).toBe(true);
  });
});
