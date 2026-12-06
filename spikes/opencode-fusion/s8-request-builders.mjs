// S8: Can harnessd (Node 24) import OpenCode's `@opencode/ai` request builders as a library, and are the
// request bodies byte-identical to what stock OpenCode v2.4.5 sends for the same input?
//
// Method (no paid key needed, nothing simulated on the client side):
//   1. A loopback capture server stands in for the provider endpoint and records raw request bytes.
//   2. Stock OpenCode v2.4.5 is pointed at it (config `providers.<id>.settings.baseURL`, fake keys) and asked for
//      a stateless generation via POST /api/experimental/generate/text.
//   3. The published npm package `@opencode/ai@2.4.5`, imported in this Node 24 process, builds the same request
//      against the same capture server.
//   4. The two raw bodies are compared byte for byte, per provider family (DeepSeek, OpenAI, Anthropic).
import { makeRecorder, sleep, startOpenCode, until } from "./lib/opencode-server.mjs";
import { startCaptureServer } from "./lib/capture-server.mjs";
import fs from "node:fs";

const rec = makeRecorder("S8");
const PROMPT = "Say hello.";
const cap = await startCaptureServer();
const { AI } = await import("@opencode/ai");
const providers = await import("@opencode/ai/providers");
const version = JSON.parse(
  fs.readFileSync(new URL("./node_modules/@opencode/ai/package.json", import.meta.url), "utf8"),
).version;
rec.check(
  "@opencode/ai imports under Node 24 (plain ESM, no Bun)",
  typeof AI?.make === "function" && typeof providers.deepseek === "function",
  { node: process.version, version },
);

// Custom config providers (static apiKey, loopback baseURL) that reuse each family's real request package, so no
// request can leave this machine. A config-level baseURL override on the built-in providers was tried first and did
// NOT survive OpenCode's catalog load, which sent the (fake-key) request to the real endpoint: see REPORT.md.
const families = [
  {
    id: "deepseek",
    capID: "cap-deepseek",
    pkg: "@opencode/ai/providers/deepseek",
    factory: providers.deepseek,
    path: "/v1",
    model: "deepseek-flash",
  },
  {
    id: "openai",
    capID: "cap-openai",
    pkg: "@opencode/ai/providers/openai/responses",
    factory: providers.openai,
    path: "/v1",
    model: "gpt-4o-mini",
  },
  {
    id: "anthropic",
    capID: "cap-anthropic",
    pkg: "@opencode/ai/providers/anthropic",
    factory: providers.anthropic,
    path: "/v1",
    model: "claude-haiku-4-5",
  },
];

const providerConfig = Object.fromEntries(
  families.map((f) => [
    f.capID,
    {
      name: `capture ${f.id}`,
      package: f.pkg,
      settings: { baseURL: `${cap.url}${f.path}`, apiKey: "sk-ef-spike-NOT-A-REAL-KEY" },
      models: { [f.model]: { name: f.model } },
    },
  ]),
);
const oc = await startOpenCode({
  // generate/text runs on the server's BASE configuration, so the config goes in the sandboxed global dir
  globalFiles: { "opencode.json": JSON.stringify({ providers: providerConfig }) },
});
const detail = {};
try {
  await oc.api("GET", "/api/location");
  for (const family of families) {
    const modelID = family.model;
    // SAFETY: never issue a generation unless the model really routes to the loopback capture server.
    const route = await until(
      `${family.capID} model to load`,
      async () => {
        const models = await oc.api("GET", "/api/model");
        return (models.json?.data ?? []).find(
          (m) => m.providerID === family.capID && m.id === modelID,
        );
      },
      { timeoutMs: 40_000 },
    ).catch(() => undefined);
    const baseURL = route?.settings?.baseURL;
    rec.check(
      `${family.id}: config model routes to the loopback capture server (nothing can leave the machine)`,
      typeof baseURL === "string" && baseURL.startsWith(cap.url),
      { baseURL, package: route?.package },
    );
    if (!(typeof baseURL === "string" && baseURL.startsWith(cap.url))) continue;
    detail[family.id] = { modelID, package: route.package };
    // --- stock OpenCode
    cap.reset();
    // The catalog listing can precede the resolver being ready: the first call answers 404 ModelNotFound, so retry that.
    let generated;
    for (let attempt = 0; attempt < 30; attempt++) {
      generated = await oc.api("POST", "/api/experimental/generate/text", {
        prompt: PROMPT,
        model: { providerID: family.capID, id: modelID },
      });
      if (generated.status !== 404) break;
      await sleep(1000);
    }
    await until(`${family.id} request captured`, () => cap.requests.length > 0, {
      timeoutMs: 15_000,
    }).catch(() => undefined);
    const ocRequest = cap.requests[0];
    detail[family.id].openCodeStatus = generated.status;
    if (!ocRequest) {
      rec.check(`${family.id}: stock OpenCode sent a request to the capture server`, false, {
        status: generated.status,
        body: generated.text.slice(0, 300),
      });
      continue;
    }
    // --- the library, in this Node 24 process
    cap.reset();
    const client = AI.make({});
    const provider = family.factory({
      apiKey: "sk-ef-spike-NOT-A-REAL-KEY",
      baseURL: `${cap.url}${family.path}`,
    });
    await client
      .generate({ model: provider.model(modelID), prompt: PROMPT })
      .catch(() => undefined);
    await client.dispose?.();
    const libRequest = cap.requests[0];
    rec.check(
      `${family.id}: the library built a request in Node 24`,
      Boolean(libRequest),
      libRequest?.path,
    );
    if (!libRequest) continue;
    detail[family.id].opencode = {
      path: ocRequest.path,
      bytes: ocRequest.bytes,
      body: ocRequest.body,
    };
    detail[family.id].library = {
      path: libRequest.path,
      bytes: libRequest.bytes,
      body: libRequest.body,
    };
    // Anthropic: the library adds ?beta=true only when the provider id is exactly "anthropic"; the loopback provider id here is cap-anthropic, so compare path without the query and record the difference.
    const stripQuery = (p) => p.split("?")[0];
    rec.check(
      `${family.id}: same endpoint path (query string ignored)`,
      stripQuery(ocRequest.path) === stripQuery(libRequest.path),
      { opencode: ocRequest.path, library: libRequest.path },
    );
    rec.check(
      `${family.id}: request body byte-identical to stock OpenCode`,
      ocRequest.body === libRequest.body,
      ocRequest.body === libRequest.body
        ? { bytes: ocRequest.bytes }
        : { opencode: ocRequest.body.slice(0, 400), library: libRequest.body.slice(0, 400) },
    );
    const interesting = [
      "content-type",
      "anthropic-version",
      "anthropic-beta",
      "authorization",
      "x-api-key",
      "user-agent",
    ];
    detail[family.id].headers = {
      opencode: Object.fromEntries(
        interesting.map((h) => [
          h,
          ocRequest.headers[h]
            ? /key|authorization/.test(h)
              ? "<redacted>"
              : ocRequest.headers[h]
            : undefined,
        ]),
      ),
      library: Object.fromEntries(
        interesting.map((h) => [
          h,
          libRequest.headers[h]
            ? /key|authorization/.test(h)
              ? "<redacted>"
              : libRequest.headers[h]
            : undefined,
        ]),
      ),
    };
  }
} catch (error) {
  rec.check("spike ran to completion", false, String(error?.stack ?? error));
} finally {
  const result = rec.finish({
    opencode: "v2.4.5 stock",
    library: `@opencode/ai@${version}`,
    detail,
  });
  await oc.stop();
  await cap.close();
  console.log(`\nS8 verdict: ${result.verdict}`);
  process.exitCode = result.verdict === "pass" ? 0 : 1;
}
