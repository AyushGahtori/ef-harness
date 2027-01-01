// covers: AREA-SHIP — an exported project can be imported into a folder that does not have one yet
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { tempDir } from "@ef-harness/test-kit";
import { bootInProcess, type InProcess } from "../bootstrap/in-process.js";

/** The portability.import and portability.export replies this test reads. */
interface PortabilityReply {
  readonly projectId: string;
  readonly message: string;
  readonly restoredTurns: number;
  readonly project: { readonly title: string };
  readonly chatTurns: readonly { readonly text: string }[];
}

let daemon: InProcess | null = null;
afterEach(async () => {
  await daemon?.stop();
  daemon = null;
});

describe("portability.import into a new folder", () => {
  it("makes the project there and brings the conversation over once", async () => {
    daemon = await bootInProcess();
    const client = await daemon.connect();
    const call = async (method: string, params: Record<string, unknown>): Promise<PortabilityReply> => (await client.request(method, params)) as PortabilityReply;
    const target = path.join(tempDir("import-new"), "moved-app");
    const exported = {
      version: 1,
      project: { title: "To-Do", workspaceDir: path.join(tempDir("import-old"), "gone") },
      links: [],
      chatTurns: [
        { role: "user", text: "a simple to-do list app", created_at: 1 },
        { role: "assistant", text: "Who will use it?", created_at: 2 },
      ],
    };

    const first = await call("portability.import", { workspaceDir: target, bundle: exported });
    expect(first).toMatchObject({ restoredTurns: 2 });
    expect(first.message).toContain("not part of this export");
    expect(fs.existsSync(path.join(target, ".git"))).toBe(true);

    const back = await call("portability.export", { projectId: first.projectId });
    expect(back.project.title).toBe("To-Do");
    expect(back.chatTurns.map((turn: { text: string }) => turn.text)).toEqual(["a simple to-do list app", "Who will use it?"]);

    const again = await call("portability.import", { workspaceDir: target, bundle: exported });
    expect(again).toMatchObject({ projectId: first.projectId, restoredTurns: 0 });
  });
});
