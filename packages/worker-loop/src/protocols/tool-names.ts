import type { StreamEvent, ToolDefinition } from "./types.js";

/**
 * Anthropic and OpenAI answer 400 to a tool name with anything but letters, digits, `_` and `-`, and
 * EF's own names have dots (`harness.run`). Names go out in this form and come back in EF's.
 */
export function wireToolName(name: string): string {
  return name.replace(/[^A-Za-z0-9_-]/g, "_");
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
