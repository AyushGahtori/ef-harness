// covers: AREA-PLAN — P3: account failures are not retried
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { FlightRecorder } from "../../src/diagnostics/flight-recorder.js";
import { describe, expect, it } from "vitest";
import { isAutoRetryableFailure } from "../../src/pipeline/pipeline-orchestrator.js";

describe("a wrong key or no credit", () => {
  it("is not retried, and a dropped connection still is", () => {
    for (const message of ["401 Unauthorized", "Incorrect API key provided", "insufficient_quota", "Your credit balance is too low"]) {
      expect(isAutoRetryableFailure("architecture", message), message).toBe(false);
    }
    expect(isAutoRetryableFailure("architecture", "fetch failed: ECONNRESET")).toBe(true);
    expect(isAutoRetryableFailure("architecture", "node reference F-401x does not resolve")).toBe(true);
  });
});

describe("a failure record", () => {
  it("keeps the model, the reply, every problem and the try number, with secrets hidden", () => {
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), "ef-failure-"));
    try {
      const recorder = new FlightRecorder(profile);
      recorder.noteModelReply("p1", "deepseek-chat", `the whole reply sk-abcdefghijklmnopqrstuvwx`);
      const file = recorder.writeFailurePacket({ projectId: "p1", stage: "architecture", role: "architecture", issues: ["first", "second"], attempt: 2 });
      const packet = JSON.parse(fs.readFileSync(file!, "utf8")) as Record<string, unknown>;
      expect(packet).toMatchObject({ model: "deepseek-chat", issues: ["first", "second"], attempt: 2 });
      expect(packet.rawOutput).toContain("the whole reply");
      expect(packet.rawOutput).not.toContain("sk-abcdefghijklmnopqrstuvwx");
    } finally {
      fs.rmSync(profile, { recursive: true, force: true });
    }
  });
});
