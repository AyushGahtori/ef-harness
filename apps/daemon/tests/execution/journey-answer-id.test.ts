// covers: a journey finds the id of what it just made, however the app wraps its answer
import { expect, it } from "vitest";
import { freshKeys, idIn } from "../../src/execution/journey-check.js";

it.each([
  ['{"id":7}', "7"],
  ['{"data":{"id":"a"}}', "a"],
  ['{"task":{"id":"b","title":"Buy milk"}}', "b"],
  ['{"ok":true,"order":{"id":3}}', "3"],
  ['{"ok":true,"data":{"task":{"id":"c"}}}', "c"],
  ['{"ok":true,"data":{"task":{"id":"c"},"user":{"id":"u"}}}', null],
  ['{"task":{"id":"b"},"user":{"id":"u"}}', null],
  ['{"tasks":[{"id":"b"}]}', null],
  ['{"error":{"code":"X"}}', null],
  ["not json", null],
])("%s", (body, id) => expect(idIn(body)).toBe(id));

it("sends a new key with each run, the same one for the same key within a run", () => {
  const body = '{"title":"Untick me","clientKey":"journey-untick","idempotency_key":"k1","id":"{id}"}';
  const one = JSON.parse(freshKeys(body, "run-a")) as Record<string, string>;
  expect(one).toEqual({ title: "Untick me", clientKey: "journey-untick-run-a", idempotency_key: "k1-run-a", id: "{id}" });
  expect(freshKeys(body, "run-a")).toBe(freshKeys(body, "run-a"));
  expect(freshKeys(body, "run-b")).not.toBe(freshKeys(body, "run-a"));
  expect((JSON.parse(freshKeys(`{"clientKey":"${"x".repeat(64)}"}`, "run-a")) as { clientKey: string }).clientKey).toHaveLength(64);
  expect(freshKeys("not json", "run-a")).toBe("not json");
  expect(freshKeys('{"title":"x"}', "run-a")).toBe('{"title":"x"}');
});
