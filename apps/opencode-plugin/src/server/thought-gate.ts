import type { HarnessdEvent } from "./harnessd/client.js";
import type { ThoughtDelta } from "./thinking.js";

/**
 * Keeps raw structured output out of the Thinking block.
 *
 * harnessd streams a call's answer text as `outputDelta` (see thinking.ts). For a plain-text draft that is readable. For a
 * structured (JSON mode) call it is the model's raw JSON, such as `{"criterion":"data.entities",...`, which the person
 * should never see: such a call shows only its status header. Prose reasoning passes; reasoning that is itself JSON (its
 * first chunk starts with `{"` or `[{`) is hidden like a draft.
 *
 * A draft is structured when its payload says so (`structured` or `json` is true), or when its text starts with `{`, `[`
 * or a code fence. Leading whitespace does not decide: nothing is shown until the first real character arrives. Verdicts
 * are kept per call and attempt (`attemptKey`), so a retry under the same callId gets its own verdict.
 */

const MAX_TRACKED_CALLS = 64;

type Verdict = "undecided" | "plain" | "structured";

/** The verdicts of one model attempt: its draft text, and its reasoning (a JSON-looking reasoning is hidden too). */
interface AttemptVerdict {
  output: Verdict;
  reasoning: Verdict;
}

function startsStructured(text: string): boolean {
  return text.startsWith("{") || text.startsWith("[") || text.startsWith("```") || text.startsWith("~~~");
}

/** Reasoning that is itself JSON: the first real reasoning chunk starts with `{"` or `[{`. */
function reasoningIsJson(text: string): boolean {
  return text.startsWith('{"') || text.startsWith("[{");
}

/** Verdicts are per call AND attempt: a retry reuses the callId, and must not inherit the attempt before it. */
export function attemptKey(payload: Record<string, unknown>): string {
  const callId = typeof payload.callId === "string" && payload.callId.length > 0 ? payload.callId : "";
  const attempt = typeof payload.attempt === "number" && Number.isInteger(payload.attempt) && payload.attempt >= 0 ? payload.attempt : 0;
  return `${callId}:${String(attempt)}`;
}

export class StructuredOutputGate {
  private readonly verdicts = new Map<string, AttemptVerdict>();

  /**
   * Whether this delta may reach the Thinking block. A hidden delta is still a call's progress: the caller counts it
   * for the drafting line (see DraftTicker).
   */
  allows(delta: ThoughtDelta, event: HarnessdEvent): boolean {
    const payload = event.payload && typeof event.payload === "object" ? (event.payload as Record<string, unknown>) : {};
    const key = attemptKey(payload);
    const state = this.verdicts.get(key) ?? { output: "undecided" as Verdict, reasoning: "undecided" as Verdict };
    if (delta.kind === "reasoning") {
      if (state.reasoning === "undecided") {
        const first = delta.text.trimStart();
        if (first.length === 0) return true;
        state.reasoning = reasoningIsJson(first) ? "structured" : "plain";
      }
      this.remember(key, state);
      return state.reasoning === "plain";
    }
    // The daemon says so for a JSON-mode call: trusted before any sniffing. Otherwise the first draft chunk decides.
    if (payload.structured === true || payload.json === true) {
      state.output = "structured";
    } else if (state.output === "undecided") {
      const first = delta.text.trimStart();
      if (first.length === 0) return false;
      state.output = startsStructured(first) ? "structured" : "plain";
    }
    this.remember(key, state);
    return state.output === "plain";
  }

  private remember(key: string, state: AttemptVerdict): void {
    this.verdicts.delete(key);
    this.verdicts.set(key, state);
    if (this.verdicts.size > MAX_TRACKED_CALLS) {
      const oldest = this.verdicts.keys().next();
      if (!oldest.done) this.verdicts.delete(oldest.value);
    }
  }
}
