// covers: AREA-DURABLE — restoring from before a build turns the code back too, the build runs again, and forward again
import { describe, expect, it, vi } from "vitest";
import { answerQuestions, approveAndStart, buildEnd, expectOwnFileKept, git, planEnd, planNow, projectDir, sendIdea, settled, waitFor } from "./gate-steps.js";
import { bootRun, type GateRun } from "./scripted-host.js";

vi.setConfig({ testTimeout: 1_200_000, hookTimeout: 120_000 });

async function build(run: GateRun): Promise<void> {
  const from = run.events.length;
  await approveAndStart(run);
  const built = await buildEnd(run, from, 700_000);
  expect(built.status, built.detail).toBe("completed");
  await settled(run);
}

const integration = (run: GateRun): string => git(projectDir(run), "for-each-ref", "--format=%(objectname)", "refs/heads/harness/integration").trim();

/** Restore is refused while anything still runs, so it is asked until the run has let go. */
async function restore(run: GateRun, step: string, pick: "first" | "newest"): Promise<string> {
  const listed = (await run.call("backups.list")) as { versions: { id: string; description: string }[] };
  const found = listed.versions.filter((version) => version.description.startsWith(step));
  const id = (pick === "first" ? found.at(-1) : found[0])!.id;
  // What was refused and how long each call took is printed, so that a restore that never happens says why.
  const tried: string[] = [];
  const began = Date.now();
  const done = await waitFor("the restore", 60_000, async () => {
    const called = Date.now();
    const answer = (await run.call("backups.restore", { id }).catch((error: Error) => {
      tried.push(`after ${String(Date.now() - called)} ms: ${error.message}`);
      return undefined;
    })) as { restored?: string; note?: string } | undefined;
    return answer?.restored ? answer : undefined;
  }).catch((error: Error) => {
    throw new Error(`${error.message}; ${String(tried.length)} calls, last: ${tried.slice(-3).join(" | ")}`);
  });
  console.log(`restore (${pick}) took ${String(Date.now() - began)} ms, ${String(tried.length)} refusals`);
  return done.note ?? "";
}

describe("restore, then build again", () => {
  it("turns the code back with the records, builds again, and goes forward to the newer state", async () => {
    const run = await bootRun();
    try {
      await sendIdea(run);
      await answerQuestions(run);
      expect((await planEnd(run)).available).toBe(true);
      await settled(run);
      await build(run);
      const first = integration(run);
      const files = git(projectDir(run), "ls-tree", "-r", "--name-only", first);
      expect(files).toContain("src/core/standup1.ts");

      const note = await restore(run, "Before the build", "first");
      expect(note).toContain("kept as harness/kept/");
      expect(integration(run)).not.toBe(first);
      expect(git(projectDir(run), "for-each-ref", "--format=%(objectname)", "refs/heads/harness/kept/")).toContain(first);
      expect((await planNow(run)).plan.tasks.length).toBeGreaterThan(0);

      await build(run);
      const again = integration(run);
      expect(git(projectDir(run), "ls-tree", "-r", "--name-only", again)).toContain("src/core/standup1.ts");

      await restore(run, "Before an earlier version", "newest");
      expect(integration(run)).toBe(first);
      expectOwnFileKept(run);
    } finally {
      await run.close();
    }
  });
});
