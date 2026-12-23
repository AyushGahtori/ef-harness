// covers: S7 — git run by the build engine leaves the event loop free to answer
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { execGit } from "../../src/execution/git-exec.js";

describe("git during a build", () => {
  it("keeps the event loop answering while a slow git runs", async () => {
    let ticks = 0;
    const timer = setInterval(() => (ticks += 1), 20);
    try {
      // A shell alias: git itself stays busy for a second and a half.
      const run = await execGit(["-c", "alias.slow=!sleep 1.5; echo done", "slow"]);
      expect(run).toMatchObject({ status: 0, stdout: "done\n" });
      expect(ticks).toBeGreaterThan(20);
    } finally {
      clearInterval(timer);
    }
  });

  it("reports a failed git, passes input, and gives a status of null on a timeout", async () => {
    expect((await execGit(["no-such-command"])).status).not.toBe(0);
    expect((await execGit(["hash-object", "--stdin"], { input: "hello\n" })).stdout.trim()).toBe("ce013625030ba8dba906f756967f9e9ca394464a");
    expect((await execGit(["-c", "alias.slow=!sleep 5", "slow"], { timeoutMs: 200 })).status).toBeNull();
  });

  it("answers once git has exited, even when a helper it started keeps the output open", async () => {
    const started = Date.now();
    const run = await execGit(["-c", "alias.bg=!sleep 30 & echo done", "bg"]);
    expect(run).toMatchObject({ status: 0, stdout: "done\n" });
    expect(Date.now() - started).toBeLessThan(20_000);
  }, 60_000);

  it("has no blocking git call left on the build path", () => {
    const folder = path.join(path.dirname(fileURLToPath(import.meta.url)), "../../src/execution");
    const blocking = fs
      .readdirSync(folder)
      .filter((name) => name.endsWith(".ts"))
      .flatMap((name) => {
        const text = fs.readFileSync(path.join(folder, name), "utf8");
        return [...text.matchAll(/(spawnSync|execFileSync|execSync)\(\s*["'`]git["'`]/g)].map(() => name);
      });
    // One left on purpose: `readProjectConfig` is one small `git show`, read by callers that cannot wait.
    expect(blocking).toEqual(["project-setup.ts"]);
  });
});
