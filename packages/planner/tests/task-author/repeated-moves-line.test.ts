// covers: AREA-PLAN — only the sentence about the move changes, never another status in the line
import { describe, expect, it } from "vitest";
import { settleRepeatedMoves } from "../../src/task-author/repeated-moves.js";

const move = { contractId: "C1", table: "bookings", noun: "booking", state: "cancelled", verb: "cancel", status: 200 };
const out = (status: number, line: string) => settleRepeatedMoves([{ id: "T1", contractIds: ["C1"], behaviors: [line] }], [{ ...move, status }], () => undefined).tasks[0]!.behaviors![0];

describe("a wrong status for the move done again", () => {
  it.each([
    [200, "Cancelling an already cancelled booking answers 409; cancelling another member's booking answers 404.", "Cancelling an already cancelled booking answers 200; cancelling another member's booking answers 404."],
    [200, "Without a sign-in the answer is 401. Cancelling again answers 409 ALREADY_CANCELLED.", "Without a sign-in the answer is 401. Cancelling again answers 200."],
    [409, "A new booking answers 201; cancelling an already cancelled booking answers 200.", "A new booking answers 201; cancelling an already cancelled booking answers 409."],
  ])("is put right in its own sentence only (%i)", (status, line, wanted) => expect(out(status, line)).toBe(wanted));
});
