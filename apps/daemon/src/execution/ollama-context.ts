/**
 * Ollama keeps only as much of a prompt as its context length holds and says nothing about the rest, and its default
 * on most computers is 4,096 tokens. A coding worker given that would work from part of its task, so the length the
 * model is loaded with is read first, as the interview does in `connections/native-oauth-turn.ts`.
 */

/** Ollama's "32k" is 32,768. */
export const MIN_OLLAMA_CODING_TOKENS = 32_000;

/** Loading a model is local and free, but a large one takes a while. */
const LOAD_TIMEOUT_MS = 60_000;

async function ask(url: string, body?: unknown, timeoutMs = 2_000): Promise<Record<string, unknown> | null> {
  try {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(timeoutMs),
      ...(body === undefined ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    });
    return response.ok ? ((await response.json()) as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** The length of the loaded model, 0 when it is not loaded, or null when this server does not answer as Ollama does. */
async function loadedTokens(origin: string, model: string): Promise<number | null> {
  const answer = await ask(`${origin}/api/ps`);
  if (!Array.isArray(answer?.models)) return null;
  const rows = answer.models as readonly { readonly name?: unknown; readonly context_length?: unknown }[];
  const found = rows.find((row) => row.name === model || row.name === `${model}:latest`);
  return typeof found?.context_length === "number" ? found.context_length : 0;
}

/** The tokens Ollama keeps of a prompt for this model, or null when it does not say. `baseUrl` ends in `/v1`. */
export async function ollamaContextTokens(baseUrl: string, model: string): Promise<number | null> {
  const origin = baseUrl.replace(/\/v1\/?$/, "");
  const loaded = await loadedTokens(origin, model);
  if (loaded === null || loaded > 0) return loaded;
  // Not loaded yet. A length set in the model's own file wins over Ollama's setting.
  const shown = await ask(`${origin}/api/show`, { model });
  const set = /(?:^|\s)num_ctx\s+(\d+)/.exec(typeof shown?.parameters === "string" ? shown.parameters : "")?.[1];
  if (set !== undefined) return Number(set);
  // Otherwise only loading it says what Ollama's setting gives. A request without a prompt loads and writes nothing.
  await ask(`${origin}/api/generate`, { model, stream: false }, LOAD_TIMEOUT_MS);
  return (await loadedTokens(origin, model)) || null;
}

/** The plain reason this length is too small to code with, and the exact fix, or null. */
export function ollamaTooSmall(model: string, tokens: number | null): string | null {
  if (tokens === null || tokens >= MIN_OLLAMA_CODING_TOKENS) return null;
  return `Ollama gives ${model} room for ${String(tokens)} tokens, but coding needs ${String(MIN_OLLAMA_CODING_TOKENS)} or more, or it reads only part of its task. In Ollama's settings raise the context length to 32k (or set OLLAMA_CONTEXT_LENGTH=32768), quit and restart Ollama, then start the build again. If the model's own file sets num_ctx, raise it there or choose another model.`;
}
