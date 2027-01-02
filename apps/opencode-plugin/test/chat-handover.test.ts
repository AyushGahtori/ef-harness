// covers: the chats a plugin instance knew reach the instance loaded after it, once, and not a folder opened much later
import { expect, it } from "vitest";
import { leaveChats, takeChats } from "../src/server/chat-handover.js";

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
