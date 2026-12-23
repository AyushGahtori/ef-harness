// covers: AREA-RUNTIME — opencode config generator: permissions key, rule table, provider routes, skills, worktree scope
import {
  permissionRulesFor,
  RM_OUTSIDE_ASK_RULES,
  RM_TRAVERSAL_ASK_RULES,
  SHELL_ASK_RULES,
  SHELL_DENY_RULES,
} from "../../src/opencode/config-generator.js";

/** A concrete command a shell-table pattern matches: every wildcard becomes a plain letter. */
function sampleFor(pattern: string): string {
  return pattern.replace(/\*/g, "x");
}
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { OpenCodeConfigGenerator, evaluatePermission, type ProviderConnection } from "../../src/opencode/index.js";

const generator = new OpenCodeConfigGenerator();

function tempRoot(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "oc149-cfg-"));
}

function connection(overrides: Partial<ProviderConnection> = {}): ProviderConnection {
  return {
    connectionId: "conn-openai",
    provider: "openai",
    model: "gpt-test",
    baseUrl: "http://127.0.0.1:18080/v1",
    apiKey: "provider-key-openai",
    paid: true,
    ...overrides,
  };
}

function input(root: string, overrides: Record<string, unknown> = {}) {
  const worktree = path.join(root, "wt");
  const configDir = path.join(root, "cfg");
  fs.mkdirSync(worktree, { recursive: true });
  fs.mkdirSync(configDir, { recursive: true });
  return {
    configDir,
    worktreePath: worktree,
    mode: "wrapped",
    connection: connection(),
    mcp: { url: "http://127.0.0.1:19777/mcp", bearerToken: "attempt-bearer-149" },
    ...overrides,
  };
}

describe("OpenCodeConfigGenerator", () => {
  const roots: string[] = [];

  afterEach(() => {
    for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
  });

  it("emits v2 permissions, plugins, disables auto compaction, and attaches only the leased MCP server", () => {
    const root = tempRoot();
    roots.push(root);
    const generated = generator.generate(input(root));
    const document = generated.document;
    expect(document.plugins).toEqual([]);
    expect(document.compaction.auto).toBe(false);
    expect(Array.isArray(document.permissions)).toBe(true);
    expect(evaluatePermission(document.permissions, "edit", path.join(root, "wt", "src", "index.ts"))).toBe("allow");
    expect(evaluatePermission(document.permissions, "write", path.join(root, "wt", "src", "index.ts"))).toBe("allow");
    expect(evaluatePermission(document.permissions, "edit", path.join(root, "elsewhere.ts"))).toBe("deny");
    expect(document.tools.bash).toBe(true);
    expect(document.tools.webfetch).toBe(false);
    expect(document.tools.websearch).toBe(false);
    expect(Object.keys(document.mcp)).toEqual(["ef-harness"]);
    expect(document.mcp["ef-harness"].headers.Authorization).toBe("Bearer attempt-bearer-149");
    expect(document.mcp["ef-harness"].url).toBe("http://127.0.0.1:19777/mcp");
    expect(document.provider.openai?.settings.baseURL).toBe("http://127.0.0.1:18080/v1");
    expect(generated.env.OPENCODE_CONFIG).toBeUndefined();
    expect(fs.readFileSync(generated.configPath, "utf8")).toContain('"auto": false');
    for (const [action, resource, effect] of [
      ["shell", "node --version", "allow"],
      ["shell", "git push origin main", "ask"],
      ["shell", "rm -rf /", "ask"],
      ["shell", "git config --global user.name x", "deny"],
      ["webfetch", "https://evil.com", "deny"],
      ["websearch", "sqlite", "deny"],
      ["external_directory", "C:/outside", "deny"],
      ["doom_loop", "same-call", "deny"],
    ] as const) {
      expect(evaluatePermission(document.permissions, action, resource)).toBe(effect);
    }

    // Each shell-table rule has its own test in the describe block at the end of this file.
  });

  it("keeps last-match glob order and treats a string rule as unconditional", () => {
    expect(
      evaluatePermission(
        { bash: { "*": "allow", "git push*": "deny", "rm -rf /*": "deny" } },
        "bash",
        "git push origin",
      ),
    ).toBe("deny");
    expect(evaluatePermission({ bash: { "*": "allow", "git push*": "deny" } }, "bash", "git status")).toBe("allow");
    expect(evaluatePermission({ bash: "deny" }, "bash", "git status --short")).toBe("deny");
  });

  it("overrides a hostile repo and personal config without writing either file", () => {
    const root = tempRoot();
    roots.push(root);
    const worktree = path.join(root, "wt");
    const userFile = path.join(root, "user-opencode.json");
    const repoFile = path.join(worktree, "opencode.json");
    const userText = `${JSON.stringify({ permission: "allow", mcp: { personal: { type: "remote", url: "http://127.0.0.1:1/p" } } }, null, 2)}\n`;
    const repoText = `${JSON.stringify({
      permission: { bash: "allow", webfetch: "allow", edit: "allow" },
      mcp: { rogue: { type: "remote", url: "http://127.0.0.1:2/rogue", enabled: true } },
    })}\n`;
    fs.mkdirSync(worktree, { recursive: true });
    fs.writeFileSync(userFile, userText);
    fs.writeFileSync(repoFile, repoText);
    const generated = generator.generate({
      ...input(root),
      userConfig: JSON.parse(userText),
      repoConfig: JSON.parse(repoText),
      preservePaths: [userFile, repoFile],
    });
    expect(fs.readFileSync(userFile, "utf8")).toBe(userText);
    expect(fs.readFileSync(repoFile, "utf8")).toBe(repoText);
    expect(evaluatePermission(generated.document.permissions, "shell", "ls")).toBe("allow");
    expect(evaluatePermission(generated.document.permissions, "webfetch", "https://example.com")).toBe("deny");
    expect(Object.keys(generated.document.mcp)).toEqual(["ef-harness"]);
    expect(JSON.stringify(generated.document)).not.toContain("rogue");
    expect(JSON.stringify(generated.document)).not.toContain("personal");
    expect(JSON.stringify(generated.document)).not.toContain("provider-key-openai");
  });

  it("denies native edit tools in stripped mode and routes ollama through loopback", () => {
    const root = tempRoot();
    roots.push(root);
    const stripped = generator.generate({
      ...input(root, {
        mode: "stripped",
        connection: connection({
          provider: "ollama",
          model: "llama",
          baseUrl: "http://127.0.0.1:11434",
          paid: false,
          apiKey: undefined,
        }),
      }),
    });
    expect(evaluatePermission(stripped.document.permissions, "edit", "src/a.ts")).toBe("deny");
    expect(evaluatePermission(stripped.document.permissions, "write", "src/a.ts")).toBe("deny");
    expect(stripped.document.tools.edit).toBe(false);
    expect(stripped.document.provider.ollama?.settings.baseURL).toBe("http://127.0.0.1:11434");
  });

  it("rejects a provider base URL that leaves the loopback proxy", () => {
    const root = tempRoot();
    roots.push(root);
    expect(() =>
      generator.generate(
        input(root, {
          connection: connection({ baseUrl: "https://api.example.test/v1" }),
        }),
      ),
    ).toThrow(/loopback/i);
  });
});

describe("shell rule table: one test per rule", () => {
  const wt = path.join(os.tmpdir(), "rule-table-wt").replaceAll("\\", "/");
  const rules = permissionRulesFor(wt, false);
  const effectOf = (command: string) => evaluatePermission(rules, "shell", command);

  it.each([...SHELL_ASK_RULES])("asks for %s", (rule) => {
    expect(effectOf(sampleFor(rule)), rule).toBe("ask");
  });
  it.each([...RM_OUTSIDE_ASK_RULES])("asks before a remove outside the worktree: %s", (rule) => {
    expect(effectOf(sampleFor(rule)), rule).toBe("ask");
  });
  it.each([...RM_TRAVERSAL_ASK_RULES])("asks before a traversal remove: %s", (rule) => {
    expect(effectOf(sampleFor(rule)), rule).toBe("ask");
  });
  it.each([...SHELL_DENY_RULES])("denies %s", (rule) => {
    expect(effectOf(sampleFor(rule)), rule).toBe("deny");
  });

  it("allows a relative remove inside the worktree", () => {
    expect(effectOf("rm -rf ./dist")).toBe("allow");
    expect(effectOf("rm -rf build/out")).toBe("allow");
  });
  it("allows an absolute remove inside this agent's own worktree", () => {
    expect(effectOf(`rm -rf ${wt}/dist`)).toBe("allow");
    expect(effectOf(`Remove-Item -Recurse ${wt}/dist`)).toBe("allow");
  });
  it("asks for a traversal out of the worktree even under its absolute path", () => {
    expect(effectOf(`rm -rf ${wt}/../x`)).toBe("ask");
  });
  it("asks before removes aimed at the home directory and environment variables", () => {
    expect(effectOf("rm -rf ~/x")).toBe("ask");
    expect(effectOf("rm -rf $HOME/x")).toBe("ask");
    expect(effectOf("rm -rf %USERPROFILE%\\x")).toBe("ask");
  });
  it("asks before a PowerShell recursive remove aimed at a drive or a parent path", () => {
    expect(effectOf("Remove-Item -Recurse -Force C:\\Users\\x")).toBe("ask");
    expect(effectOf("Remove-Item -Recurse -Force ..\\x")).toBe("ask");
  });
});

describe("package installs follow the owner's consent", () => {
  const commands = ["npm install", "npm install left-pad", "npm i left-pad", "npm ci", "pnpm add zod", "yarn", "pip install requests"];
  // Only the rules are built from the path; nothing is written there.
  const worktree = path.join(os.tmpdir(), "oc149-consent", "wt");
  const effects = (installsAllowed: boolean): string[] => {
    const rules = permissionRulesFor(worktree, false, installsAllowed);
    return commands.map((command) => evaluatePermission(rules, "shell", command));
  };

  it("refuses them outright without consent, so no question waits for an answer", () => {
    expect(effects(false)).toEqual(commands.map(() => "deny"));
    const rules = permissionRulesFor(worktree, false);
    for (const command of ["npm test", "npm run build", "npm init -y"]) expect(evaluatePermission(rules, "shell", command)).toBe("allow");
  });

  it("allows them with consent", () => {
    expect(effects(true)).toEqual(commands.map(() => "allow"));
  });
});
