// covers: AREA-UI — the first view of the connections screen offers one plain way, with the key box right there
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ConnectionsPanel } from "../../src/dashboard/ConnectionsPanel.js";

const catalog = {
  saved: [], localModels: [], oauthFlows: [], cliLogs: [], geminiOptIn: false, platform: "win32",
  routing: { activeBackend: null, roleRoutes: {}, connectionDefaults: {}, allowPaidFallback: false },
  apiProviders: [{ id: "deepseek", displayName: "DeepSeek API", billingKind: "api_key", billingLabel: "Pay per Token", keyPrefixHint: "sk-", defaultModel: "d", models: ["d"], supportedEfforts: ["off"], consoleUrl: "https://platform.deepseek.com/api_keys" }],
  clis: [],
};

describe("the first AI connection", () => {
  it("shows the key box on top in plain words and every other way under Other ways", () => {
    const view = { projectInfo: null, project: { id: "m1" }, link: null } as never;
    const html = renderToStaticMarkup(createElement(ConnectionsPanel, { view, callRpc: async () => null, cliLogsLive: [], initialCatalog: catalog }));
    const [first, other] = html.split("Other ways to connect") as [string, string];
    expect(first).toContain('type="password"');
    expect(first).toContain("Make one at platform.deepseek.com/api_keys");
    expect(first.replace(/<[^>]+>/g, " ")).not.toMatch(/Probe|OAuth|PKCE|roles|CLI/);
    for (const way of ["Connect ChatGPT Plus / Pro in Browser", "Connect GitHub Copilot in Browser", "Connect OpenRouter in Browser", "Models &amp; Thinking", "API Keys &amp; Local"]) {
      expect(other).toContain(way);
    }
    expect(other).not.toContain("<details open");
  });
});
