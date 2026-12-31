// A stand-in CLI prints what each vendor CLI prints; the folder name has a space, as many Windows user folders do.
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CLI_COMMAND_CATALOG, type SubscriptionCliId } from "../cli-command-catalog.js";
import { runCliTurn } from "../cli-structured-turn.js";

let dir = "";
let binary = "";

beforeAll(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "ef cli "));
  const script = path.join(dir, "stand-in.cjs");
  writeFileSync(
    script,
    [
      "#!/usr/bin/env node",
      "if (process.argv.includes('status')) { console.log(process.env.STAND_IN_AUTH || '{}'); process.exit(0); }",
      "process.stdin.resume();",
      "process.stdin.on('end', () => {",
      "  for (const line of JSON.parse(process.env.STAND_IN_LINES)) console.log(JSON.stringify(line));",
      "  process.exitCode = Number(process.env.STAND_IN_EXIT || 0);",
      "});",
    ].join("\n"),
  );
  if (process.platform === "win32") {
    binary = path.join(dir, "cli.cmd");
    writeFileSync(binary, `@echo off\r\n"${process.execPath}" "%~dp0stand-in.cjs" %*\r\n`);
  } else {
    binary = script;
    chmodSync(script, 0o755);
  }
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

function turn(cliId: SubscriptionCliId, lines: readonly unknown[], exit = 0, authMethod = "claude.ai") {
  return runCliTurn({
    cliId,
    mode: "structured",
    stage: "planning",
    role: "planner",
    prompt: "The prompt",
    binaryOverride: binary,
    envOverrides: { STAND_IN_LINES: JSON.stringify(lines), STAND_IN_EXIT: String(exit), STAND_IN_AUTH: JSON.stringify({ authMethod }) },
  });
}

describe("CLI turns against a stand-in CLI", () => {
  it("reads a Gemini CLI answer and leaves the echoed prompt out", async () => {
    const result = await turn("gemini", [
      { type: "init", session_id: "s", model: "gemini-3.8-flash" },
      { type: "message", role: "user", content: "The prompt" },
      { type: "message", role: "assistant", content: "Hello ", delta: true },
      { type: "message", role: "assistant", content: "there", delta: true },
      { type: "result", status: "success", stats: { total_tokens: 3 } },
    ]);
    expect(result.text).toBe("Hello there");
  });

  it("reads an OpenCode answer and its token counts", async () => {
    const result = await turn("opencode", [
      { type: "step_start", part: { type: "step-start" } },
      { type: "text", part: { type: "text", text: "Done." } },
      { type: "step_finish", part: { type: "step-finish", tokens: { input: 11, output: 2, cache: { read: 7 } } } },
    ]);
    expect(result.text).toBe("Done.");
    // OpenCode leaves the cache reads out of `input`; EF counts them in.
    expect(result.usage).toMatchObject({ inputTokens: 18, outputTokens: 2, cachedInputTokens: 7 });
  });

  it("does not take a Claude Code error result as the answer", async () => {
    await expect(
      turn("claude-code", [{ type: "result", subtype: "success", is_error: true, result: "Credit balance is too low" }]),
    ).rejects.toMatchObject({ failureClass: "quota_exhausted", message: expect.stringContaining("Credit balance is too low") });
  });

  it("counts Claude Code's cost on a per-token key, and not on a plan", async () => {
    const lines = [{ type: "result", subtype: "success", is_error: false, result: "ok", total_cost_usd: 0.42 }];
    await expect(turn("claude-code", lines, 0, "api_key")).resolves.toMatchObject({ text: "ok", billedCostUsd: 0.42 });
    const plan = await turn("claude-code", lines);
    expect(plan.billedCostUsd).toBeUndefined();
  });

  it("adds up what each OpenCode step cost, also when the turn fails", async () => {
    const step = (cost: number) => ({ type: "step_finish", part: { type: "step-finish", cost, tokens: { input: 1, output: 1 } } });
    const good = await turn("opencode", [step(0.25), { type: "text", part: { type: "text", text: "Done." } }, step(0.5)]);
    expect(good.billedCostUsd).toBeCloseTo(0.75);
    await expect(turn("opencode", [step(0.25), { type: "error", error: { name: "APIError", data: { message: "Credit balance is too low" } } }], 1)).rejects.toMatchObject({ billedCostUsd: 0.25 });
  });

  it("reports a failed Codex turn by the CLI's own words, not by the transcript", async () => {
    await expect(
      turn(
        "codex",
        [
          { type: "item.completed", item: { type: "agent_message", text: "The page returns 401 unauthorized." } },
          { type: "turn.failed", error: { message: "You've hit your usage limit." } },
        ],
        1,
      ),
    ).rejects.toMatchObject({ failureClass: "quota_exhausted" });
  });

  it("says so when a CLI sends events but no answer", async () => {
    await expect(
      turn("gemini", [
        { type: "init", session_id: "s", model: "m" },
        { type: "result", status: "success" },
      ]),
    ).rejects.toMatchObject({ message: expect.stringContaining("sent no answer") });
  });

  it("tells a Gemini CLI user that personal Google sign-in no longer works there", async () => {
    await expect(
      turn("gemini", [{ type: "result", status: "error", error: { type: "Error", message: "Please migrate to another product." } }], 1),
    ).rejects.toMatchObject({ failureClass: "auth_required", message: expect.stringContaining("Gemini API key") });
  });

  it("gives opencode a provider/model id and drops one it cannot name", () => {
    const args = (model: string) => CLI_COMMAND_CATALOG.opencode.buildStructuredArgs({ model });
    expect(args("deepseek-v4-pro")).toContain("deepseek/deepseek-v4-pro");
    expect(args("anthropic/claude-sonnet-5-6")).toContain("anthropic/claude-sonnet-5-6");
    expect(args("default")).not.toContain("--model");
  });
});
