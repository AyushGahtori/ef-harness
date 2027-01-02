import path from "node:path";

/**
 * OpenCode can load this plugin again while it runs (EF was updated, a setting changed). The new instance starts without
 * the chats the old one knew, so a planning run that goes on would write into none of them until the person types. The
 * old instance leaves its chats here for the one that follows. Kept on `globalThis`: a new load is a new module.
 */
export interface Handover {
  readonly chats: readonly { readonly sessionID: string; readonly workItemId?: string }[];
  readonly at: number;
}

/** A folder opened long after is no reload: its chats come as they are shown. */
const KEPT_MS = 60_000;
const KEY = Symbol.for("ef-harness.chat-handover");

function kept(): Map<string, Handover> {
  const host = globalThis as unknown as Record<symbol, Map<string, Handover> | undefined>;
  return (host[KEY] ??= new Map());
}

export function leaveChats(directory: string, chats: Handover["chats"], now: number = Date.now()): void {
  if (chats.length > 0) kept().set(path.resolve(directory), { chats, at: now });
}

/** Takes what the last instance of this folder left, once. */
export function takeChats(directory: string, now: number = Date.now()): Handover["chats"] {
  const key = path.resolve(directory);
  const left = kept().get(key);
  kept().delete(key);
  return left !== undefined && now - left.at <= KEPT_MS ? left.chats : [];
}
