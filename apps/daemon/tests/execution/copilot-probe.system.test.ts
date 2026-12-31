// covers: AREA-EXECUTION — a `gh` without Copilot is not asked for it: it would wait for an answer nobody gives
import fs from "node:fs";
import path from "node:path";
import { tempDir } from "@ef-harness/test-kit";
import { afterEach, expect, it, vi } from "vitest";
import { probeAllForeignRuntimes } from "../../src/execution/foreign-runtime-registry.js";

afterEach(() => vi.unstubAllEnvs());

it("asks gh for Copilot only when gh has it", async () => {
  const root = tempDir("gh copilot");
  const asked = path.join(root, "asked.txt");
  if (process.platform === "win32") fs.writeFileSync(path.join(root, "gh.cmd"), `@echo off\r\necho x>>"${asked}"\r\necho 1.2.3\r\n`);
  else fs.writeFileSync(path.join(root, "gh"), `#!/bin/sh\necho x >> "${asked}"\necho 1.2.3\n`, { mode: 0o755 });
  const system = process.platform === "win32" ? path.join(process.env.SystemRoot ?? "C:\\Windows", "System32") : "/usr/bin:/bin";
  vi.stubEnv("PATH", `${root}${path.delimiter}${system}`);
  vi.stubEnv("LOCALAPPDATA", path.join(root, "local"));
  vi.stubEnv("XDG_DATA_HOME", path.join(root, "xdg"));
  vi.stubEnv("HOME", root);
  vi.stubEnv("USERPROFILE", root);
  const copilot = async () =>
    (
      await probeAllForeignRuntimes({
        broker: null,
        openCodeBinaryPath: "no-such-opencode-binary",
        openCodeConnection: { connectionId: "none", provider: "openai", model: "none", baseUrl: "http://127.0.0.1:9/v1", paid: false },
        openCodeJobs: { attach: () => ({ ok: false, mode: "degraded", reason: "test" }), killProcessTree: () => undefined, degradedReason: () => null } as never,
      })
    ).copilot;

  expect(await copilot()).toMatchObject({ installed: false, version: null });
  expect(fs.existsSync(asked)).toBe(false);

  fs.mkdirSync(path.join(root, "xdg", "gh", "copilot"), { recursive: true });
  expect(await copilot()).toMatchObject({ installed: true, version: "1.2.3" });
});
