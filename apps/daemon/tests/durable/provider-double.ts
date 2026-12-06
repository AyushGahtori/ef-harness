// Loopback provider double for the discovery pipeline. It speaks the real OpenAI chat-completions protocol over a
// real HTTP socket and is named as a double (CONTRIBUTING_AGENTS.md: doubles are allowed only for paid providers).
// Copied from chat/discovery-routing.test.ts so the durable tests do not depend on that file.
import http from "node:http";

export const HORSE_TINDER_PROMPT =
  "Build Horse Tinder, a mobile-first web app for horse owners to browse and match horses. Two horses Buttercup and Duke should appear in the sample deck. Make it a simple website I can open in a browser. Choose the stack and the local storage yourself.";

function locateQuote(text: string, quote: string, turn = "turn-0001") {
  const start = text.indexOf(quote);
  if (start < 0) {
    throw new Error(`Quote not found in prompt: ${quote}`);
  }
  return { turn, start, end: start + quote.length, quote };
}

function unescapeXml(value: string): string {
  return value
    .replaceAll("&quot;", '"')
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

function extractDataBlock(promptText: string, source: string): string {
  const pattern = new RegExp(`<data source="${source}">\\r?\\n([\\s\\S]*?)\\r?\\n</data>`);
  const match = pattern.exec(promptText);
  return match?.[1] ? unescapeXml(match[1]) : "";
}

export function buildDiscoveryCompletion(promptText: string): string {
  if (promptText.includes("prompt_id: opening-review@1")) {
    return JSON.stringify({
      rubrics: [
        {
          rubric: "opening.1",
          covered: ["purpose", "platform"],
          claims: [
            {
              criterion: "product.purpose",
              kind: "value",
              value: "Browse and match horses",
              evidence: [locateQuote(HORSE_TINDER_PROMPT, "Build Horse Tinder, a mobile-first web app for horse owners to browse and match horses")],
            },
          ],
          smallest_gap: null,
        },
        {
          rubric: "opening.2",
          covered: ["audience"],
          claims: [
            {
              criterion: "product.audience",
              kind: "value",
              value: "horse owners",
              evidence: [locateQuote(HORSE_TINDER_PROMPT, "horse owners")],
            },
          ],
          smallest_gap: null,
        },
        {
          rubric: "opening.4",
          covered: ["acceptance_example"],
          claims: [
            {
              criterion: "workflows.primary",
              kind: "value",
              value: "Two horses Buttercup and Duke appear in the sample deck",
              evidence: [locateQuote(HORSE_TINDER_PROMPT, "Two horses Buttercup and Duke should appear in the sample deck")],
            },
          ],
          smallest_gap: null,
        },
        {
          rubric: "opening.5",
          covered: ["delegation"],
          claims: [
            {
              criterion: "constraints.stack_preferences",
              kind: "delegation",
              value: null,
              evidence: [locateQuote(HORSE_TINDER_PROMPT, "Choose the stack and the local storage yourself.")],
            },
          ],
          smallest_gap: null,
        },
      ],
      follow_up: null,
      domains: [
        {
          pack: "web",
          evidence: [locateQuote(HORSE_TINDER_PROMPT, "Make it a simple website I can open in a browser")],
          certain: true,
        },
      ],
    });
  }

  if (promptText.includes("prompt_id: batch-resolve@1")) {
    const rawCriteria = extractDataBlock(promptText, "criteria");
    const criteria = JSON.parse(rawCriteria) as Array<{ id: string; questionId: string }>;
    const proposals = criteria.map((criterion) => {
      if (criterion.id === "delivery.platform") {
        return {
          criterion: criterion.id,
          question: criterion.questionId,
          status: "settled",
          basis: "explicit",
          value: "mobile_first_web",
          evidence: [locateQuote(HORSE_TINDER_PROMPT, "Make it a simple website I can open in a browser")],
          rule: null,
          premises: [],
          delegation: null,
          conflict: null,
          missing_detail: null,
        };
      }
      if (criterion.id === "deploy.target") {
        return {
          criterion: criterion.id,
          question: criterion.questionId,
          status: "settled",
          basis: "explicit",
          value: "local_browser",
          evidence: [locateQuote(HORSE_TINDER_PROMPT, "open in a browser")],
          rule: null,
          premises: [],
          delegation: null,
          conflict: null,
          missing_detail: null,
        };
      }
      return {
        criterion: criterion.id,
        question: criterion.questionId,
        status: "missing",
        basis: null,
        value: null,
        evidence: [],
        rule: null,
        premises: [],
        delegation: null,
        conflict: null,
        missing_detail: `Clarify ${criterion.id}`,
      };
    });
    return JSON.stringify({ proposals, proposed_gaps: [] });
  }

  if (promptText.includes("prompt_id: clarify@1")) {
    const rawQuestion = extractDataBlock(promptText, "question");
    const rawOptions = extractDataBlock(promptText, "options");
    const questionMeta = JSON.parse(rawQuestion) as { question_id: string; criterion: string };
    const options = JSON.parse(rawOptions) as Array<{ id: string; label: string; recommended?: boolean }>;
    return JSON.stringify({
      question_id: questionMeta.question_id,
      criterion: questionMeta.criterion,
      text: `For Horse Tinder, how should we handle ${questionMeta.criterion}?`,
      options: options.map((opt) => ({
        id: opt.id,
        label: opt.label,
        recommended: opt.recommended === true,
      })),
      free_text: true,
    });
  }

  return "<!DOCTYPE html><html><head><title>Horse Tinder</title></head><body><h1>Horse Tinder</h1></body></html>";
}


export interface ProviderDouble {
  readonly baseUrl: string;
  /** Prompts seen so far, one entry per request. */
  readonly seen: string[];
  /** While set, requests whose prompt contains the marker wait (a reply in progress). */
  hold(marker: string): void;
  release(): void;
  /** Resolves when a held request has arrived, so a test can act while a reply is mid-flight. */
  heldRequest(): Promise<void>;
  close(): Promise<void>;
}

export async function startProviderDouble(): Promise<ProviderDouble> {
  const seen: string[] = [];
  let marker: string | null = null;
  let released: (() => void) | null = null;
  let gate: Promise<void> = Promise.resolve();
  let arrived: (() => void) | null = null;
  let arrival: Promise<void> = new Promise((resolve) => {
    arrived = resolve;
  });
  const server = http.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { messages?: Array<{ content?: string }> };
      const promptText = parsed.messages?.map((m) => m.content ?? "").join("\n") ?? "";
      seen.push(promptText);
      const respond = (): void => {
        if (response.destroyed || response.writableEnded) return;
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            choices: [{ message: { content: buildDiscoveryCompletion(promptText) } }],
            usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 },
          }),
        );
      };
      if (marker !== null && promptText.includes(marker)) {
        arrived?.();
        void gate.then(respond);
        return;
      }
      respond();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  const port = address && typeof address === "object" ? address.port : 0;
  return {
    baseUrl: `http://127.0.0.1:${String(port)}/v1/chat/completions`,
    seen,
    hold(next) {
      marker = next;
      gate = new Promise((resolve) => {
        released = resolve;
      });
      arrival = new Promise((resolve) => {
        arrived = resolve;
      });
    },
    release() {
      marker = null;
      released?.();
    },
    heldRequest: () => arrival,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
