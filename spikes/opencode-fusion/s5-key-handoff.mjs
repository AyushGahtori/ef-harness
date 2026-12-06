// S5: Can the plugin read a connected provider's API key?
//
// Flow: connect a clearly fake key through OpenCode's own "Connect provider" HTTP route, then ask the plugin
// (through its RPC) to call ctx.integration.connection.active() and .resolve(). The decision is recorded in
// REPORT.md: either `resolve` yields the secret (single-write design) or it does not (dual-write form).
// The key is a throwaway marker; no real credential is used anywhere in this spike.
import { makeRecorder, startOpenCode, until } from "./lib/opencode-server.mjs";

const rec = makeRecorder("S5");
const oc = await startOpenCode({ pluginMode: "language" });
const FAKE_KEY = "sk-ef-spike-NOT-A-REAL-KEY-0000";

try {
  await oc.api("GET", "/api/location");
  await until("plugin setup", () => oc.log().some((e) => e.kind === "setup.done"), {
    timeoutMs: 40_000,
  });

  const connect = await oc.api("POST", "/api/integration/deepseek/connect/key", {
    key: FAKE_KEY,
    label: "spike",
  });
  rec.check(
    "key connected through OpenCode's own connect route",
    connect.status === 204 || connect.status === 200,
    { status: connect.status, body: connect.text.slice(0, 300) },
  );

  const integrations = await oc.api("GET", "/api/integration/deepseek");
  rec.note(
    "integration view as any client sees it (does it expose the secret?)",
    JSON.parse(JSON.stringify(integrations.json ?? integrations.text)),
  );
  const credentials = await oc.api("GET", "/api/credential");
  const credentialsText = JSON.stringify(credentials.json ?? credentials.text);
  // Informational, not a pass/fail: OpenCode's authenticated HTTP API returns stored keys in clear text.
  rec.note(
    "SECURITY: GET /api/credential (password-protected) returns the stored key in clear text",
    { exposesSecret: credentialsText.includes(FAKE_KEY) },
  );

  const probe = await oc.api("POST", "/api/rpc/ef-spike/probeKey", {
    input: { providerID: "deepseek" },
  });
  rec.check("plugin RPC reached", probe.status === 200, {
    status: probe.status,
    body: probe.text.slice(0, 400),
  });
  const output = probe.json?.output;
  rec.note("plugin view of the connection", output);
  const resolvedText = JSON.stringify(output?.resolved ?? null);
  rec.check(
    "active() returns the connection the user just made",
    Boolean(output?.active),
    output?.active,
  );
  rec.check(
    "S5 decision input: connection.resolve() yields the API key to the plugin",
    resolvedText.includes(FAKE_KEY),
    resolvedText,
  );
} catch (error) {
  rec.check("spike ran to completion", false, String(error?.stack ?? error));
} finally {
  const result = rec.finish({ opencode: "v2.4.5 stock" });
  await oc.stop();
  console.log(`\nS5 verdict: ${result.verdict}`);
  process.exitCode = result.verdict === "pass" ? 0 : 1;
}
