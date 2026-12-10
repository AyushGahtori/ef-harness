// covers: AREA-TOOLING — the in-process daemon boots one after another with different paths in one worker, passes every
// createHarnessDaemon option through, and fakeProject gives a folder with a .git marker and a README
import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { fakeProject, inProcessDaemon } from "../src/index.js";

it("boots two daemons with different profiles and pipes one after the other in one worker", async () => {
  const first = await inProcessDaemon();
  await first.hello();
  await first.close();

  const second = await inProcessDaemon();
  await second.hello();
  expect(second.profileDir).not.toBe(first.profileDir);
  expect(second.pipePath).not.toBe(first.pipePath);
  expect(await second.call("session.ping")).toEqual({ ok: true });
  await second.close();
});

it("passes a createHarnessDaemon option through instead of a fixed list", async () => {
  const daemon = await inProcessDaemon({ daemonVersion: "custom-9", handshakeMs: 4_000 });
  const hello = (await daemon.hello()) as { daemonVersion: string };
  expect(hello.daemonVersion).toBe("custom-9");
  await daemon.close();
});

it("fakeProject gives a folder with a .git marker and a README", () => {
  const dir = fakeProject("alpha");
  expect(fs.existsSync(path.join(dir, ".git"))).toBe(true);
  expect(fs.readFileSync(path.join(dir, "README.md"), "utf8")).toBe("# alpha\n");
});
