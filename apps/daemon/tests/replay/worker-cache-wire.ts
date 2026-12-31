import {
  prepareAnthropicMessages,
  prepareOpenAICompatibleChat,
  prepareOpenAIResponses,
  type AdapterCallOptions,
  type ConversationMessage,
  type ModelProfile,
} from "@ef-harness/worker-loop";
import {
  createCacheModeSimulator,
  tokenize,
  type CacheMode,
  type WireBlock,
} from "./prefix-cache-simulator.js";
import { answerWords, profileOf, turnRequest } from "./worker-run-fixture.js";

/**
 * Turns a worker conversation into the request a provider sees (through the real adapter that sends it), reads the
 * blocks and cache marks from that body, and replays it through one simulated cache rule.
 */
export const OPTIONS: AdapterCallOptions = { baseUrl: "https://gate.test", apiKey: "gate-test-key-0000000000000001" };

export interface WireCall {
  readonly blocks: WireBlock[];
  readonly marks: number[] | undefined;
}

/** Tokens of a piece of request text. JSON tool schemas split on punctuation as well as spaces. */
function wordsOf(text: string): string[] {
  return tokenize(text);
}

function partsOf(content: unknown): Array<Record<string, unknown>> {
  if (typeof content === "string") return [{ type: "text", text: content }];
  return Array.isArray(content) ? (content as Array<Record<string, unknown>>) : [];
}

function toolWords(tool: unknown): string[] {
  return JSON.stringify(tool).split(/[^A-Za-z0-9_.-]+/).filter((word) => word.length > 0);
}

/** The chat body: tools, then each message part as one block. Chat has no default write, so marks come from the body. */
function chatWire(body: Record<string, unknown>): WireCall {
  const blocks: WireBlock[] = [];
  const marks: number[] = [];
  for (const tool of (body.tools as unknown[] | undefined) ?? []) blocks.push(toolWords(tool));
  for (const message of body.messages as Array<Record<string, unknown>>) {
    for (const part of partsOf(message.content)) {
      blocks.push(wordsOf(String(part.text ?? "")));
      if (part.cache_control !== undefined) marks.push(blocks.length - 1);
    }
  }
  return { blocks, marks: marks.length > 0 ? marks : undefined };
}

/** The Responses body: a marked part is an explicit breakpoint; with none, the provider's default applies. */
function responsesWire(body: Record<string, unknown>): WireCall {
  const blocks: WireBlock[] = [];
  const explicit: number[] = [];
  for (const tool of (body.tools as unknown[] | undefined) ?? []) blocks.push(toolWords(tool));
  for (const item of body.input as Array<Record<string, unknown>>) {
    if (item.content === undefined) {
      blocks.push(toolWords(item));
      continue;
    }
    for (const part of partsOf(item.content)) {
      blocks.push(wordsOf(String(part.text ?? "")));
      if (part.prompt_cache_breakpoint !== undefined) explicit.push(blocks.length - 1);
    }
  }
  return { blocks, marks: explicit.length > 0 ? explicit : undefined };
}

/** The Anthropic body: a block with cache_control is a mark; no marks means nothing is cached. */
function anthropicWire(body: Record<string, unknown>): WireCall {
  const blocks: WireBlock[] = [];
  const marks: number[] = [];
  for (const tool of (body.tools as Array<Record<string, unknown>> | undefined) ?? []) {
    blocks.push(toolWords(tool));
    if (tool.cache_control !== undefined) marks.push(blocks.length - 1);
  }
  for (const part of (body.system as Array<Record<string, unknown>> | undefined) ?? []) {
    blocks.push(wordsOf(String(part.text ?? "")));
    if (part.cache_control !== undefined) marks.push(blocks.length - 1);
  }
  for (const message of body.messages as Array<Record<string, unknown>>) {
    for (const part of partsOf(message.content)) {
      blocks.push(wordsOf(String(part.text ?? "")));
      if (part.cache_control !== undefined) marks.push(blocks.length - 1);
    }
  }
  return { blocks, marks };
}

/** The provider each cache rule is measured on, with the request builder that provider's adapter uses. */
export const RULE_WIRE: Record<CacheMode, (messages: readonly ConversationMessage[], call: number) => WireCall> = {
  "longest-prefix": (messages, call) =>
    chatWire(prepareOpenAICompatibleChat(turnRequest({ profile: deepSeekProfile(), model: "deepseek-v4-flash", route: "api_key", messages, call }), OPTIONS).body),
  "deepseek-units": (messages, call) =>
    chatWire(prepareOpenAICompatibleChat(turnRequest({ profile: deepSeekProfile(), model: "deepseek-v4-flash", route: "api_key", messages, call }), OPTIONS).body),
  "openai-breakpoint": (messages, call) =>
    responsesWire(prepareOpenAIResponses(turnRequest({ profile: profileOf("gpt-5"), model: "gpt-5.6", route: "api_key", messages, call }), OPTIONS).body),
  "anthropic-marks": (messages, call) =>
    anthropicWire(prepareAnthropicMessages(turnRequest({ profile: profileOf("claude-sonnet"), model: "claude-sonnet-4-5", route: "api_key", messages, call }), OPTIONS).body),
};

function deepSeekProfile(): ModelProfile {
  return { ...profileOf("gpt-5"), id: "deepseek-gate", provider: "deepseek", family: "deepseek" };
}

export interface Row {
  readonly input: number;
  readonly hit: number;
  readonly miss: number;
  /** Words this call has that the previous call did not: the new tokens of the step. */
  readonly fresh: number;
  /** Longest common prefix with the previous call's words. */
  readonly shared: number;
}

export interface ModeResult {
  readonly mode: CacheMode;
  readonly rows: readonly Row[];
  readonly hitAll: number;
  readonly hitWarm: number;
  readonly uncached: number;
  readonly missTokens: number;
  readonly freshShare: number;
}

function commonPrefixLength(a: readonly string[], b: readonly string[]): number {
  const limit = Math.min(a.length, b.length);
  let index = 0;
  while (index < limit && a[index] === b[index]) index += 1;
  return index;
}

/** Replays `calls` (the messages of each step, in order) through one cache rule. */
export function replay(mode: CacheMode, calls: readonly (readonly string[])[]): ModeResult {
  const simulator = createCacheModeSimulator(mode);
  const rows: Row[] = [];
  let previous: string[] = [];
  calls.forEach((texts, index) => {
    const messages = texts.map((text) => ({ role: "user" as const, text }));
    const wire = RULE_WIRE[mode](messages, index + 1);
    const simulated = simulator.request({ blocks: wire.blocks, marks: wire.marks, output: answerWords(index + 1) });
    const words = wire.blocks.flat();
    const shared = commonPrefixLength(words, previous);
    rows.push({
      input: simulated.inputTokens,
      hit: simulated.hitTokens,
      miss: simulated.missTokens,
      fresh: words.length - shared,
      shared,
    });
    previous = words;
  });
  const warm = rows.slice(1);
  const sum = (items: readonly Row[], pick: (row: Row) => number) => items.reduce((total, row) => total + pick(row), 0);
  return {
    mode,
    rows,
    hitAll: sum(rows, (row) => row.hit) / sum(rows, (row) => row.input),
    hitWarm: sum(warm, (row) => row.hit) / sum(warm, (row) => row.input),
    uncached: sum(rows, (row) => row.input),
    missTokens: sum(rows, (row) => row.miss),
    freshShare: sum(warm, (row) => row.fresh) / sum(warm, (row) => row.input),
  };
}

export function percent(value: number): string {
  return `${(value * 100).toFixed(2)}%`;
}

export function printTable(label: string, results: readonly ModeResult[]): void {
  const lines = results.map(
    (result) =>
      `${label.padEnd(6)} ${result.mode.padEnd(18)} all ${percent(result.hitAll).padStart(7)}  warm ${percent(result.hitWarm).padStart(7)}  ` +
      `uncached ${String(result.uncached).padStart(7)}  miss ${String(result.missTokens).padStart(7)}  new/prompt ${percent(result.freshShare)}`,
  );
  console.info(lines.join("\n"));
}

