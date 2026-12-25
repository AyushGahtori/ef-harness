// covers: AREA-WORKER — a worker may read the list of settings, never the settings themselves
import { expect, it } from "vitest";
import { isSecretFile } from "../src/read-tools/path-guard.js";

it("the example of the settings is readable, real settings files are not", () => {
  for (const file of [".env.example", "app/.env.sample", ".env.template"]) expect(isSecretFile(file), file).toBe(false);
  for (const file of [".env", ".env.local", ".env.production", ".env.example.local", ".envrc", ".git/config", "a.pem"]) expect(isSecretFile(file), file).toBe(true);
});
