// covers: a journey finds the id of what it just made, however the app wraps its answer
import { expect, it } from "vitest";
import { idIn } from "../../src/execution/journey-check.js";

it.each([
  ['{"id":7}', "7"],
  ['{"data":{"id":"a"}}', "a"],
  ['{"task":{"id":"b","title":"Buy milk"}}', "b"],
  ['{"ok":true,"order":{"id":3}}', "3"],
  ['{"task":{"id":"b"},"user":{"id":"u"}}', null],
  ['{"tasks":[{"id":"b"}]}', null],
  ['{"error":{"code":"X"}}', null],
  ["not json", null],
])("%s", (body, id) => expect(idIn(body)).toBe(id));
