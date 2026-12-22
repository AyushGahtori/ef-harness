// covers: AREA-CHAT — a chat message's files are sent, and one that cannot be is named
import { describe, expect, it } from "vitest";
import { latestInput } from "../src/server/brain-model.js";

const user = (...content: unknown[]) => [{ role: "user", content }];

describe("files on a message", () => {
  it("are taken in every form the host gives them", () => {
    const input = latestInput(
      user(
        { type: "text", text: "Build this" },
        { type: "file", filename: "spec.pdf", mediaType: "application/pdf", data: new Uint8Array([37, 80, 68, 70]) },
        { type: "file", filename: "a.png", mediaType: "image/png", data: "data:image/png;base64,aGk=" },
        { type: "file", filename: "b.txt", mediaType: "text/plain", data: "aGVsbG8=" },
      ),
    );
    expect(input.kind === "text" && input.files?.map((file) => [file.fileName, file.base64Data])).toEqual([
      ["spec.pdf", "JVBERg=="],
      ["a.png", "aGk="],
      ["b.txt", "aGVsbG8="],
    ]);
  });

  it("alone still make a message, and one that is too big is named", () => {
    const only = latestInput(user({ type: "file", filename: "a.txt", mediaType: "text/plain", data: "aGk=" }));
    expect(only.kind === "text" && only.text).toBe("I attached these files.");
    const big = latestInput(user({ type: "text", text: "Look" }, { type: "file", filename: "huge.pdf", data: new Uint8Array(3_000_000) }));
    expect(big.kind === "text" && big.text).toContain("huge.pdf is too large to send");
    expect(big.kind === "text" && big.files).toBeUndefined();
  });
});
