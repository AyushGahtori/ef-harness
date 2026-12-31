import { expect, test } from "vitest";
import { add } from "./main";

test("adds", () => expect(add(1, 2)).toBe(3));
