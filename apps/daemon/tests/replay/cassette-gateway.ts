import { createHash } from "node:crypto";
import type { ModelSessionStore } from "../../src/models/model-session-store.js";
import { ModelSessions, type SessionGateway } from "../../src/models/model-session.js";
import { layoutToTurn, prefixHash } from "../../src/models/prompt-layout.js";
import { PrefixCacheSimulator, tokenize, type SimulatedRequest } from "./prefix-cache-simulator.js";

export interface CassetteEntry {
  readonly key: string;
  readonly role: string;
  readonly response: Record<string, unknown>;
}

export interface StageRow {
  calls: number;
  input: number;
  hit: number;
  miss: number;
  output: number;
  reasoning: number;
}

export interface CassetteReport {
  readonly stages: Record<string, StageRow>;
  /** Keys that had no recording; each used the fallback. */
  readonly missing: string[];
}

const sha = (text: string): string => createHash("sha256").update(text).digest("hex");

/**
 * The gateway port for replays. A request is keyed by role, the prefix hash (everything before the
 * volatile part) and the SHA-256 of the volatile part. A recorded response is returned as it was
 * recorded; a missing key goes to `fallback` and is listed in the report. Nothing here opens a socket.
 */
export class CassetteGateway {
  private readonly entries = new Map<string, CassetteEntry>();
  private readonly simulator = new PrefixCacheSimulator();
  private readonly rows = new Map<string, StageRow>();
  readonly missing: string[] = [];

  /** Every entry the gateway holds, including ones it learned while recording. */
  get cassette(): CassetteEntry[] {
    return [...this.entries.values()];
  }

  constructor(
    entries: readonly CassetteEntry[],
    private readonly fallback: (role: string, volatile: string) => Record<string, unknown> | undefined,
    /** When true, a fallback answer is stored as a new entry and is not listed as missing. */
    private readonly recording = false,
  ) {
    for (const entry of entries) this.entries.set(entry.key, entry);
  }

  sessions(store: ModelSessionStore): ModelSessions {
    return new ModelSessions(this.sessionGateway(), store);
  }

  report(): CassetteReport {
    return { stages: Object.fromEntries([...this.rows.entries()].sort(([a], [b]) => a.localeCompare(b))), missing: [...this.missing] };
  }

  private sessionGateway(): SessionGateway {
    return {
      completeRoleTurn: async (role, request) => {
        const layout = request.layout;
        if (layout === undefined) throw new Error("cassette gateway needs a PromptLayout");
        const volatile = layout.volatile.map((message) => message.text).join("\n");
        const key = `${role}:${prefixHash(layout)}:${sha(volatile)}`;
        let entry = this.entries.get(key);
        if (entry === undefined) {
          this.missing.push(key);
          const response = this.fallback(role, volatile);
          if (response === undefined) throw new Error(`cassette miss for ${role} ${key.slice(0, 24)}`);
          entry = { key, role, response };
          if (this.recording) {
            this.entries.set(key, entry);
            this.missing.pop();
          }
        }
        const turn = layoutToTurn(layout);
        const input = tokenize([turn.systemPrompt, turn.zone2, ...turn.messages.map((message) => `${message.role}: ${message.text}`)].join("\n"));
        const text = JSON.stringify(entry.response);
        const simulated: SimulatedRequest = this.simulator.request(input, tokenize(text));
        const stage = role;
        const row = this.rows.get(stage) ?? { calls: 0, input: 0, hit: 0, miss: 0, output: 0, reasoning: 0 };
        row.calls += 1;
        row.input += simulated.inputTokens;
        row.hit += simulated.hitTokens;
        row.miss += simulated.missTokens;
        row.output += simulated.outputTokens;
        this.rows.set(stage, row);
        return {
          role,
          provider: "deepseek",
          model: "cassette",
          text,
          parsed: entry.response,
          usage: {
            inputTokens: simulated.inputTokens,
            outputTokens: simulated.outputTokens,
            cacheCreationInputTokens: 0,
            cacheReadInputTokens: simulated.hitTokens,
            reasoningTokens: 0,
            totalTokens: simulated.inputTokens + simulated.outputTokens,
            costMicroUsd: 0,
          },
          costMicroUsd: 0,
        } as never;
      },
    };
  }
}
