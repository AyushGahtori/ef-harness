// covers: the last chat of a folder outlives the app;
// covers: the chats a plugin instance knew reach the instance loaded after it, once, and not a folder opened much later
import { expect, it } from "vitest";
import { lastChat, leaveChats, rememberChat, takeChats } from "../src/server/chat-handover.js";

it("hands a folder's chats to the next load of the plugin, once", () => {
  leaveChats("/work/clinic", [{ sessionID: "ses-1", workItemId: "WI-2" }, { sessionID: "ses-2" }], 1_000);
  expect(takeChats("/work/other", 2_000)).toEqual([]);
  expect(takeChats("/work/clinic/", 2_000)).toEqual([{ sessionID: "ses-1", workItemId: "WI-2" }, { sessionID: "ses-2" }]);
  expect(takeChats("/work/clinic", 2_000)).toEqual([]);
});

it("forgets them after a minute", () => {
  leaveChats("/work/clinic", [{ sessionID: "ses-1" }], 1_000);
  expect(takeChats("/work/clinic", 62_000)).toEqual([]);
});

it("keeps the last chat of each folder on the disk, for when the whole app was closed", async () => {
  const disk = new Map<string, unknown>();
  const storage = { get: async (key: string) => disk.get(key), set: async (key: string, value: never) => void disk.set(key, value) };
  expect(await lastChat(storage, "/work/clinic")).toBeNull();
  await rememberChat(storage, "/work/clinic", "ses-1");
  await rememberChat(storage, "/work/clinic/", "ses-2", "WI-2");
  expect(await lastChat(storage, "/work/clinic")).toEqual({ sessionID: "ses-2", workItemId: "WI-2" });
  expect(await lastChat(storage, "/work/other")).toBeNull();
});
