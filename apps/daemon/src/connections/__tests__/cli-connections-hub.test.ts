import { describe, expect, it } from "vitest";
import {
  CLI_COMMAND_CATALOG,
  SUBSCRIPTION_CLI_IDS,
  buildSafeSpawnCommand,
  parseCursorListModelsOutput,
} from "../cli-command-catalog.js";
import { CliOutputRingBuffer, stripAnsiAndRedact } from "../cli-output-log.js";
import { classifyCliFailure, extractJsonFromCliText } from "../cli-structured-turn.js";
import {
  readConnectionRouting,
  resolveEffectiveRouteForRole,
  writeConnectionRouting,
} from "../routing-settings.js";
import type { GlobalBrokerDb } from "@ef-harness/db";

function fakeBroker(): GlobalBrokerDb {
  const settings = new Map<string, string>();
  return {
    writer: {
      get: (_sql: string, params: unknown[]) => {
        const key = String(params[0] ?? "");
        return settings.has(key) ? { value: settings.get(key) } : undefined;
      },
      run: (_sql: string, params: unknown[]) => {
        settings.set(String(params[0] ?? ""), String(params[1] ?? ""));
      },
    },
  } as unknown as GlobalBrokerDb;
}

describe("Connections Hub — CLI catalog, failure classification, redaction & routing", () => {
  it("generates structured, worker & compatibility-fallback args with model and thinking effort", () => {
    expect(SUBSCRIPTION_CLI_IDS).toEqual(["cursor", "codex", "copilot", "gemini", "claude-code", "opencode", "antigravity"]);

    const codexArgs = CLI_COMMAND_CATALOG.codex.buildStructuredArgs({
      model: "gpt-5.3-codex",
      effort: "max",
      schemaFilePath: "C:/tmp/s.json",
    });
    expect(codexArgs).toContain("--json");
    expect(codexArgs).toContain("gpt-5.3-codex");
    expect(codexArgs).toContain('model_reasoning_effort="xhigh"');
    expect(codexArgs).toContain("--output-schema");

    const codexFallback = CLI_COMMAND_CATALOG.codex.buildStructuredArgs({
      model: "gpt-5.3-codex",
      effort: "max",
      compatFallback: true,
    });
    expect(codexFallback).not.toContain("--json");
    expect(codexFallback).not.toContain("--output-schema");

    const cursorWorker = CLI_COMMAND_CATALOG.cursor.buildWorkerArgs({
      model: "claude-4-sonnet",
      cwd: "C:/repo",
    });
    expect(cursorWorker).toContain("--force");
    expect(cursorWorker).toContain("--trust");
    expect(cursorWorker).toContain("claude-4-sonnet");

    const copilotArgs = CLI_COMMAND_CATALOG.copilot.buildStructuredArgs({
      model: "claude-sonnet-4",
      effort: "high",
    });
    expect(copilotArgs).toContain("--reasoning-effort=high");

    const cmdWrap = buildSafeSpawnCommand("C:\\Users\\Dev\\AppData\\Roaming\\npm\\codex.cmd", ["--version"]);
    if (process.platform === "win32") {
      expect(cmdWrap.command.toLowerCase()).toContain("cmd");
      expect(cmdWrap.args.at(-1)).toBe('""C:\\Users\\Dev\\AppData\\Roaming\\npm\\codex.cmd" "--version""');
      expect(cmdWrap.windowsVerbatimArguments).toBe(true);
    }
  });

  it("classifies all CLI failure classes deterministically with actionable recovery hints", () => {
    const base = { exitCode: 1, stdout: "", stderr: "", cliDisplayName: "Cursor CLI", loginCmd: "agent login" };
    expect(classifyCliFailure({ ...base, interactiveHang: true }).failureClass).toBe("interactive_prompt_hang");
    expect(classifyCliFailure({ ...base, timedOut: true }).failureClass).toBe("timeout_or_stall");
    expect(classifyCliFailure({ ...base, stderr: "spawn agent ENOENT" }).failureClass).toBe("binary_not_found");
    expect(classifyCliFailure({ ...base, stderr: "error: unknown option '--json-schema'" }).failureClass).toBe("flag_incompatible");
    expect(classifyCliFailure({ ...base, stderr: "401 Unauthorized: please log in first" }).failureClass).toBe("auth_required");
    expect(classifyCliFailure({ ...base, stderr: "subscription_sharing_usage_limit_exceeded" }).failureClass).toBe("quota_exhausted");
    const rl = classifyCliFailure({ ...base, stderr: "HTTP 429 Too Many Requests. Try again in 12s" });
    expect(rl.failureClass).toBe("rate_limited");
    expect(rl.retryAfterMs).toBe(12_000);
    expect(classifyCliFailure({ ...base, stderr: "segfault" }).failureClass).toBe("nonzero_exit_crash");
  });

  it("extracts JSON reliably from plain, fenced, or prose-wrapped CLI output", () => {
    expect(extractJsonFromCliText('{"ok":true}')).toEqual({ ok: true, value: { ok: true } });
    expect(extractJsonFromCliText('Here is the plan:\n```json\n{"tasks":[1,2]}\n```')).toEqual({
      ok: true,
      value: { tasks: [1, 2] },
    });
    expect(extractJsonFromCliText('Done! {"status":"ready"} thanks')).toEqual({
      ok: true,
      value: { status: "ready" },
    });
    expect(extractJsonFromCliText("not json at all")).toEqual({ ok: false });
  });

  it("takes the last of whole answers in a row, and never a piece of a cut-off one", () => {
    // Seen live from `agy --json-schema`: its own answer, then the checked one.
    expect(extractJsonFromCliText('{"answer": 5} {"answer":5}')).toEqual({ ok: true, value: { answer: 5 } });
    expect(extractJsonFromCliText('{"a": {"b": "x } {"}}{"a":{"b":"y"}}')).toEqual({ ok: true, value: { a: { b: "y" } } });
    expect(extractJsonFromCliText('Here it is: {"tasks": [{"n": 1}]}\n{"tasks":[{"n":1},{"n":2}]}')).toEqual({ ok: true, value: { tasks: [{ n: 1 }, { n: 2 }] } });
    expect(extractJsonFromCliText('{"a": {"b": 1}')).toEqual({ ok: false });
    expect(extractJsonFromCliText('{"a": {"b": 1}, "c": {"d": 2}')).toEqual({ ok: false });
    expect(extractJsonFromCliText('{"a": 1} {"a": {"b": 2}')).toEqual({ ok: false });
  });

  it("strips ANSI escapes and redacts secrets in the CLI terminal ring buffer", () => {
    const clean = stripAnsiAndRedact(
      "\u001b[32mAuth sk-ant-secretkey1234567890 Bearer eyJhbGciOiJIUzI1NiJ9.abcdefghijklmno\u001b[0m",
      ["my-extra-secret-token"],
    );
    expect(clean).not.toContain("\u001b[32m");
    expect(clean).not.toContain("sk-ant-secretkey");
    expect(clean).not.toContain("eyJhbGciOiJIUzI1NiJ9");
    expect(clean).toContain("[REDACTED]");

    const buf = new CliOutputRingBuffer();
    const events: string[] = [];
    buf.subscribe((e) => events.push(e.type));
    buf.startRun({
      runId: "r1",
      cliId: "cursor",
      stage: "architecture",
      role: "architect",
      model: "claude-4-sonnet",
      effort: "high",
      commandDisplay: "agent -p",
    });
    buf.appendChunk("r1", "stdout", "Working with AIzaSyAbCdEfGhIjKlMnOpQrStUvWxYz12345\n");
    buf.finishRun("r1", { status: "completed", exitCode: 0 });
    expect(events).toEqual(["cli.run.started", "cli.output.chunk", "cli.run.finished"]);
    const listed = buf.list(5);
    expect(listed).toHaveLength(1);
    expect(listed[0]?.outputLines[0]).toContain("[REDACTED]");
    expect(listed[0]?.outputLines[0]).not.toContain("AIzaSy");
  });

  it("persists 1-click active backend toggles and per-role model + thinking overrides", () => {
    const broker = fakeBroker();
    expect(readConnectionRouting(broker).activeBackend).toBeNull();

    writeConnectionRouting(broker, {
      activeBackend: { kind: "cli", id: "cursor", model: "claude-4-sonnet", effort: "high" },
      roleRoutes: {
        worker: { kind: "api", id: "deepseek", model: "deepseek-flash", effort: "low" },
      },
      connectionDefaults: {
        "cli:cursor": { model: "claude-4-sonnet", effort: "high", maxConcurrency: 2 },
      },
    });

    expect(resolveEffectiveRouteForRole(broker, "architect")).toEqual({
      kind: "cli",
      id: "cursor",
      model: "claude-4-sonnet",
      effort: "high",
    });
    expect(resolveEffectiveRouteForRole(broker, "worker")).toEqual({
      kind: "api",
      id: "deepseek",
      model: "deepseek-flash",
      effort: "low",
    });
  });

  it("verifies read-only structured CLI args, worker args, Cursor live model parsing, and exclusive native OAuth switching", () => {
    const cursorStruct = CLI_COMMAND_CATALOG.cursor.buildStructuredArgs({ model: "composer-2.5" });
    expect(cursorStruct).toContain("--mode");
    expect(cursorStruct).toContain("ask");
    expect(cursorStruct).toContain("--stream-partial-output");
    expect(cursorStruct).toContain("composer-2.5");
    expect(cursorStruct).not.toContain("--force");

    const codexStruct = CLI_COMMAND_CATALOG.codex.buildStructuredArgs({ model: "gpt-5.3-codex", effort: "high" });
    expect(codexStruct).toContain("--sandbox");
    expect(codexStruct).toContain("read-only");

    const claudeWorker = CLI_COMMAND_CATALOG["claude-code"].buildWorkerArgs({
      model: "claude-sonnet-4-20250514",
      effort: "high",
      cwd: "C:/repo",
    });
    expect(claudeWorker).toContain("--permission-mode");
    expect(claudeWorker).toContain("acceptEdits");
    expect(claudeWorker).toContain("--effort");

    const opencodeArgs = CLI_COMMAND_CATALOG.opencode.buildStructuredArgs({
      model: "deepseek/deepseek-chat",
      effort: "high",
    });
    expect(opencodeArgs).toContain("--format");
    expect(opencodeArgs).toContain("json");
    expect(opencodeArgs).toContain("--variant");
    expect(opencodeArgs).toContain("high");

    const parsedCursorModels = parseCursorListModelsOutput(
      "Available models\n\nauto - Auto (default)\ncomposer-2.5 - Composer 2.5 (current)\ngrok-4.7-high - Grok 4.7 High\u200B\nTip: use --model",
    );
    expect(parsedCursorModels).toEqual(["auto", "composer-2.5", "grok-4.7-high"]);

    // Exclusive switching to native GitHub Copilot OAuth
    const broker = fakeBroker();
    writeConnectionRouting(broker, {
      activeBackend: { kind: "oauth", id: "copilot", model: "claude-sonnet-4", effort: "high" },
      allowPaidFallback: false,
    });
    expect(resolveEffectiveRouteForRole(broker, "planner")).toEqual({
      kind: "oauth",
      id: "copilot",
      model: "claude-sonnet-4",
      effort: "high",
    });
    expect(resolveEffectiveRouteForRole(broker, "worker")).toEqual({
      kind: "oauth",
      id: "copilot",
      model: "claude-sonnet-4",
      effort: "high",
    });
    expect(readConnectionRouting(broker).allowPaidFallback).toBe(false);
  });
});
