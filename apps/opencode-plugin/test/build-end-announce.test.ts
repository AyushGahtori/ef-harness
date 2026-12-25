/**
 * Every end of a build leaves one closing line in the chat: when no chat turn was watching, and when the window was
 * closed at the end. Never twice, and nobody is asked anything.
 */
import { describe, expect, it } from "vitest";
import { BuildEndAnnouncer, type TakenEnd } from "../src/server/build-end.js";

const failed: TakenEnd = { type: "build.failed", payload: { message: "The build stopped before any code was written. Reason: Git is missing." }, failures: {} };

function setup(ends: (TakenEnd | null)[], options: { busy?: () => boolean; report?: string; sessions?: string[] } = {}) {
  const said: [string, string][] = [];
  const queued: (() => void)[] = [];
  const posted: string[] = [];
  const post: (() => void)[] = [];
  const held: string[] = [];
  const announcer = new BuildEndAnnouncer({
    take: async () => ends.shift() ?? null,
    report: async () => options.report,
    say: async (sessionID, text, shown) => {
      said.push([sessionID, text]);
      post.push(shown);
    },
    hold: async (id) => void held.push(id),
    posted: async (id) => void posted.push(id),
    sessions: () => options.sessions ?? ["ses_1"],
    busy: options.busy ?? (() => false),
    schedule: (run) => void queued.push(run),
    log: () => undefined,
  });
  const run = async (): Promise<void> => {
    queued.shift()?.();
    await new Promise((resolve) => setImmediate(resolve));
  };
  return { said, queued, announcer, run, posted, post, held };
}

describe("the closing line of a build nobody was watching", () => {
  it("is said when the chat opens, once", async () => {
    const { said, announcer } = setup([failed]);
    await announcer.opened("ses_2");
    await announcer.opened("ses_2");
    expect(said).toHaveLength(1);
    expect(said[0]![0]).toBe("ses_2");
    expect(said[0]![1]).toContain("before any code was written");
    expect(said[0]![1]).toContain("/build");
  });

  it("is said a moment after a live end, so a live turn can say it first", async () => {
    const { said, queued, announcer, run } = setup([failed]);
    announcer.onEvent({ seq: 1, type: "build.failed", payload: {} }, false);
    expect(said).toHaveLength(0);
    expect(queued).toHaveLength(1);
    await run();
    expect(said).toHaveLength(1);
  });

  it("waits while a chat turn is running, and leaves a replayed event to the opening", async () => {
    let busy = true;
    const { said, queued, announcer, run } = setup([failed], { busy: () => busy });
    announcer.onEvent({ seq: 1, type: "build.completed", payload: {} }, true);
    expect(queued).toHaveLength(0);
    announcer.onEvent({ seq: 2, type: "build.completed", payload: {} }, false);
    await run();
    expect(said).toHaveLength(0);
    busy = false;
    await run();
    expect(said).toHaveLength(1);
  });

  it("is the report when there is one, and after a killed backend says how to go on", async () => {
    const done: TakenEnd = { type: "build.completed", payload: { status: "completed", readyToLand: true, message: "Build completed." }, failures: {} };
    const withReport = setup([done], { report: "Your app is ready. 4 tasks accepted, 0 failed." });
    await withReport.announcer.opened("ses_1");
    expect(withReport.said[0]![1]).toBe("Your app is ready. 4 tasks accepted, 0 failed.");
    const killed = setup([{ type: "recovery.unexpected_end", payload: { message: "The last session ended unexpectedly." }, failures: {} }]);
    await killed.announcer.opened("ses_1");
    expect(killed.said[0]![1]).toContain("/resume");
  });

  it("is not taken while there is no chat to say it in", async () => {
    const ends = [failed];
    const { announcer, run } = setup(ends, { sessions: [] });
    announcer.onEvent({ seq: 1, type: "build.failed", payload: {} }, false);
    await run();
    expect(ends).toHaveLength(1);
  });

  it("counts as taken only once the chat has shown it", async () => {
    const { announcer, posted, post } = setup([{ ...failed, id: "e1" }]);
    await announcer.opened("ses_1");
    expect(posted).toEqual([]);
    post[0]!();
    expect(posted).toEqual(["e1"]);
  });

  it("gives a live turn the words, or nothing when they were already said", async () => {
    const { announcer } = setup([failed]);
    expect((await announcer.words())?.text).toContain("Git is missing");
    expect(await announcer.words()).toBeNull();
  });
});

describe("a line that waits for a busy chat", () => {
  it("keeps its claim while the chat is busy, and stops once it is posted", async () => {
    const { announcer, run, held, queued } = setup([{ ...failed, id: "end-1" }], { busy: () => true });
    const words = await announcer.words();
    await run();
    await run();
    expect(held).toEqual(["end-1", "end-1"]);
    words!.shown();
    await run();
    expect(held).toHaveLength(2);
    expect(queued).toHaveLength(0);
  });
});
