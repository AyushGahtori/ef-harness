// covers: AREA-WORKER — a worker may read the list of settings, never the settings themselves
import { expect, it } from "vitest";
import { WindowedFileReader } from "../src/read-tools/index.js";
import { isSecretFile } from "../src/read-tools/path-guard.js";
import { largeProfile, tempDir, writeFile } from "./read-tools/helpers.js";

it("the example of the settings is readable, real settings files are not", () => {
  for (const file of [".env.example", "app/.env.sample", ".env.template"]) expect(isSecretFile(file), file).toBe(false);
  for (const file of [".env", ".env.local", ".env.production", ".env.example.local", ".envrc", ".git/config", "a.pem"]) expect(isSecretFile(file), file).toBe(true);
});

it("shows a model the names in the example, never what somebody pasted behind them", () => {
  const root = tempDir("ef-env-");
  const lines = ["# Mail server", "SMTP_PASSWORD=hunter2-made-up", "export SESSION_SECRET = 'made-up-one", "made-up-two'", "# OLD_KEY=made-up-three", "# the password is: made-up-four", ""];
  writeFile(root, ".env.example", lines.join("\r\n"));
  const reader = new WindowedFileReader({ worktreePath: root, modelProfile: largeProfile() });
  const shown = JSON.stringify([reader.readFile(".env.example"), reader.grepFiles("SMTP")]);
  expect(reader.grepFiles("hunter2").matches).toEqual([]);
  expect(shown).toContain("SMTP_PASSWORD=");
  expect(shown).toContain("SESSION_SECRET =");
  expect(shown).toContain("# Mail server");
  expect(shown).not.toMatch(/made-up-|hunter2/);
});
