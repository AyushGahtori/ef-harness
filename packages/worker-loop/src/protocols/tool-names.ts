import type { StreamEvent, ToolDefinition } from "./types.js";

/**
 * Anthropic and OpenAI answer 400 to a tool name with anything but letters, digits, `_` and `-`, and
 * EF's own names have dots (`harness.run`). Names go out in this form and come back in EF's.
 */
export function wireToolName(name: string): string {
  return name.replace(/[^A-Za-z0-9_-]/g, "_");
}

const OWN_TOOL_NAME = /\b(?:harness|kb)\.[a-z_]+\b/g;

/**
 * The pinned text of a request, saying what the request itself says: tools are named as they go out (`kb_search`, not
 * `kb.search`), a listed tool that was not offered is left off, and the kernel rules already sent as the system text
 * are not sent a second time. The history that follows is left as it is: it may quote files.
 */
export function wireRequestText(body: string, kernelRules: string, offered: readonly string[]): string {
  const cut = body.indexOf("\n[zone:history]");
  const pinned = cut < 0 ? body : body.slice(0, cut);
  const rest = cut < 0 ? "" : body.slice(cut);
  const names = new Set(offered);
  const once = pinned.replace(`[zone:kernel]\n${kernelRules}\n`, "[zone:kernel]\n");
  const listed = once.replace(/^- (kb\.[a-z_]+)\r?\n?/gm, (line, name: string) => (names.has(name) ? line : ""));
  return wireToolNamesIn(listed, names) + rest;
}

export function wireToolNamesIn(text: string, offered: ReadonlySet<string>): string {
  return text.replace(OWN_TOOL_NAME, (name) => (offered.has(name) ? wireToolName(name) : name));
}

export async function* withOwnToolNames(
  events: AsyncIterable<StreamEvent>,
  tools: readonly ToolDefinition[],
): AsyncIterable<StreamEvent> {
  const own = new Map(tools.map((tool) => [wireToolName(tool.name), tool.name]));
  const restore = (name: string): string => own.get(name) ?? name;
  for await (const event of events) {
    if (event.type === "tool_call") yield { ...event, call: { ...event.call, name: restore(event.call.name) } };
    else if (event.type === "tool_call_delta") yield { ...event, name: restore(event.name) };
    else if (event.type === "malformed_tool_args") yield { ...event, item: { ...event.item, name: restore(event.item.name) } };
    else yield event;
  }
}
