// covers: AREA-LOCAL — a build never codes with an Ollama model that would read only part of its task
import http from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import type { BuildCoordinator } from "../../src/execution/build-coordinator.js";
import { resolveCodingConnection } from "../../src/execution/coding-connection.js";
import type { ActiveProjectRuntime } from "../../src/project/project-runtime.js";

const servers: http.Server[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.close();
});

/** An Ollama whose model is loaded with `loaded` tokens once something asks for it; `numCtx` is set in the model's file. */
async function ollama(options: { loaded: number; alreadyLoaded?: boolean; numCtx?: number }): Promise<{ url: string; asked: string[] }> {
  const asked: string[] = [];
  let isLoaded = options.alreadyLoaded === true;
  const server = http.createServer((req, res) => {
    asked.push(req.url ?? "");
    const reply = (body: unknown): void => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    req.resume().on("end", () => {
      if (req.url === "/v1/models") return reply({ data: [{ id: "qwen3-coder:30b" }] });
      if (req.url === "/api/ps") return reply({ models: isLoaded ? [{ name: "qwen3-coder:30b", context_length: options.loaded }] : [] });
      if (req.url === "/api/show") return reply(options.numCtx === undefined ? {} : { parameters: `num_ctx    ${String(options.numCtx)}` });
      isLoaded = true;
      return reply({ done: true });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  servers.push(server);
  return { url: `http://127.0.0.1:${String((server.address() as { port: number }).port)}/v1`, asked };
}

function resolve(url: string) {
  const self = {
    opts: { getBroker: () => undefined, localModelUrls: { ollama: url, lmstudio: "http://127.0.0.1:9/v1" } },
    readVaultKeyInMemory: async () => null,
  } as unknown as BuildCoordinator;
  return resolveCodingConnection(self, {} as ActiveProjectRuntime);
}

describe("coding with an Ollama model", () => {
  it("is refused, with the fix, when the loaded context is too small", async () => {
    const server = await ollama({ loaded: 4096, alreadyLoaded: true });
    await expect(resolve(server.url)).resolves.toMatchObject({
      kind: "none",
      reason: expect.stringMatching(/room for 4096 tokens.*OLLAMA_CONTEXT_LENGTH=32768.*restart Ollama/),
    });
  });

  it("loads the model to learn the length when nothing else says", async () => {
    const server = await ollama({ loaded: 4096 });
    await expect(resolve(server.url)).resolves.toMatchObject({ kind: "none" });
    expect(server.asked).toContain("/api/generate");
  });

  it("is refused for a small length set in the model's own file, without loading it", async () => {
    const server = await ollama({ loaded: 4096, numCtx: 8192 });
    await expect(resolve(server.url)).resolves.toMatchObject({ kind: "none", reason: expect.stringContaining("8192 tokens") });
    expect(server.asked).not.toContain("/api/generate");
  });

  it("goes ahead with enough room, and the worker is told how much", async () => {
    const server = await ollama({ loaded: 32_768 });
    await expect(resolve(server.url)).resolves.toMatchObject({ kind: "local", model: "qwen3-coder:30b", contextTokens: 32_768 });
  });
});
