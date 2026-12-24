// covers: the guard that keeps hidden answers out of the folder the app under test can read
import fs from "node:fs";
import path from "node:path";
import { tempDir } from "@ef-harness/test-kit";
import { expect, it } from "vitest";
import { assertHeldBackStaysOutOfSlot, type MaterializedCheck } from "../../src/runner/materialize.js";

const refused = { status: 401, error: { code: "UNAUTHENTICATED", message: "Authentication required" } };
const check = (checkId: string, visibility: "visible" | "held_back", input: unknown, expected: unknown): MaterializedCheck =>
  ({ ref: { checkId, checkVersion: 1, visibility }, input, expected, entry: "src/session-check.ts" }) as unknown as MaterializedCheck;

function slotWith(text: string): string {
  const root = tempDir("ef-held-back");
  fs.mkdirSync(path.join(root, ".harness-verifier", "visible"), { recursive: true });
  fs.writeFileSync(path.join(root, ".harness-verifier", "visible", "a.json"), text);
  return root;
}

it("lets a hidden check expect the same error as a visible one", () => {
  const checks = [check("a", "visible", [null], refused), check("b", "held_back", [""], refused)];
  expect(() => assertHeldBackStaysOutOfSlot(slotWith(JSON.stringify(refused)), checks)).not.toThrow();
});

it("lets a hidden check expect back what it sent", () => {
  const checks = [check("b", "held_back", { title: "Buy oat milk" }, { title: "Buy oat milk", done: false })];
  expect(() => assertHeldBackStaysOutOfSlot(slotWith(JSON.stringify({ title: "Buy oat milk" })), checks)).not.toThrow();
});

it("still stops when an answer only the hidden check knows is there", () => {
  const checks = [check("a", "visible", [null], refused), check("b", "held_back", ["x"], { code: "SESSION_EXPIRED" })];
  expect(() => assertHeldBackStaysOutOfSlot(slotWith("...SESSION_EXPIRED..."), checks)).toThrow(/leaked/);
});
