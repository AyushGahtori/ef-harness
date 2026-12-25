// covers: AREA-EXEC — a package install does not see the keys in EF's own environment
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { packageManagerEnv } from "@ef-harness/sandbox";
import { tempDir } from "@ef-harness/test-kit/temp.js";
import { installStage } from "../../src/sequential-runner/dependency-population.js";

/** Writes what it can see; run both as a package's install script and as the project's `.pnpmfile.cjs`. */
const SPY = 'require("node:fs").writeFileSync(process.env.INIT_CWD ? require("node:path").join(process.env.INIT_CWD, "seen.json") : "seen.json", JSON.stringify(process.env));';

const write = (root: string, file: string, text: string): void => {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), text);
};

/** A project with one local package that has an install script, and no need for the internet. */
function project(): string {
  const root = tempDir("ef-install-env");
  write(root, "package.json", JSON.stringify({ name: "app", private: true, dependencies: { helper: "file:./helper" } }));
  write(root, "helper/package.json", JSON.stringify({ name: "helper", version: "1.0.0", scripts: { postinstall: "node spy.js" } }));
  write(root, "helper/spy.js", SPY);
  return root;
}

const seen = (root: string): Record<string, string> => JSON.parse(fs.readFileSync(path.join(root, "seen.json"), "utf8")) as Record<string, string>;

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("what an install can see", () => {
  it("runs a package's install script without EF's keys, with the proxy and the registry settings", () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "made-up-secret-1");
    vi.stubEnv("EF_HARNESS_TOKEN", "made-up-secret-2");
    vi.stubEnv("HTTPS_PROXY", "http://127.0.0.1:9");
    vi.stubEnv("npm_config_registry", "http://127.0.0.1:9/");
    const root = project();
    const windows = process.platform === "win32";
    const done = spawnSync(windows ? "npm.cmd" : "npm", ["install", "--foreground-scripts", "--offline", "--no-audit", "--no-fund"], { cwd: root, shell: windows, env: packageManagerEnv(), encoding: "utf8" });
    expect(done.status, done.stderr).toBe(0);
    const env = seen(root);
    expect(JSON.stringify(env)).not.toContain("made-up-secret");
    expect(env["HTTPS_PROXY"]).toBe("http://127.0.0.1:9");
    expect(env["npm_config_registry"]).toBe("http://127.0.0.1:9/");
    expect(env["HOME"] ?? env["USERPROFILE"]).toBeTruthy();
  });

  it("keeps a key that the person's own registry file asks for, and not one a project's file asks for", () => {
    const home = tempDir("ef-install-home");
    write(home, ".npmrc", "//registry.example.invalid/:_authToken=${MY_REGISTRY_PASS}\n");
    const env = packageManagerEnv({}, { HOME: home, MY_REGISTRY_PASS: "a", OTHER_API_KEY: "b" });
    expect(env).toEqual({ HOME: home, MY_REGISTRY_PASS: "a" });
  });

  it("installs the build's packages without EF's keys, also for code the project brings itself", async () => {
    const root = project();
    write(root, ".pnpmfile.cjs", SPY.replace("process.env.INIT_CWD ?", "false ?"));
    const lock = spawnSync("pnpm", ["install", "--lockfile-only", "--ignore-scripts", "--ignore-workspace"], { cwd: root, shell: process.platform === "win32", env: packageManagerEnv(), encoding: "utf8" });
    expect(lock.status, lock.stderr).toBe(0);
    fs.rmSync(path.join(root, "seen.json"), { force: true });
    vi.stubEnv("ANTHROPIC_API_KEY", "made-up-secret-3");
    const before = process.cwd();
    await installStage("pnpm", root, tempDir("ef-install-store"), false);
    expect(process.cwd()).toBe(before);
    expect(JSON.stringify(seen(root))).not.toContain("made-up-secret");
  }, 30_000);
});
