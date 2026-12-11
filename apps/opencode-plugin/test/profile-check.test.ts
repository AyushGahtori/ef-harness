// covers: AREA-PLUGIN — a pipe that serves another profile is classified as profile_mismatch: its message is shown and the supervisor does not retry it
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { EfPluginConfig } from "../src/server/config.js";
import { ProfileMismatchError, otherServedProfile } from "../src/server/harnessd/profile-check.js";
import { classifyLaunchError } from "../src/server/harnessd/supervisor.js";

const config: EfPluginConfig = {
  pipePath: "\\\\.\\pipe\\efharness-test",
  profileDir: path.join("C:", "EFHarness-dev"),
  tokenPath: path.join("C:", "EFHarness-dev", "session.token"),
  autoLaunch: true,
  nodePath: "node",
  daemonEntry: "C:/x/harnessd-main.js",
  daemonVersion: undefined,
  launchTimeoutMs: 100,
  bootTimeoutMs: 1_000,
  turnTimeoutMs: 1_000,
  logFile: undefined,
};

describe("profile mismatch", () => {
  it("otherServedProfile is null for the same profile and the served path otherwise", () => {
    expect(otherServedProfile(path.join("C:", "EFHarness-dev"), path.join("C:", "EFHarness-dev"))).toBeNull();
    expect(otherServedProfile(undefined, path.join("C:", "EFHarness-dev"))).toBeNull();
    expect(otherServedProfile(path.join("C:", "Other"), path.join("C:", "EFHarness-dev"))).toBe(path.resolve(path.join("C:", "Other")));
  });

  it("the error carries the served profile and the one-line fix", () => {
    const error = new ProfileMismatchError(path.join("C:", "Other"));
    expect(error.servedProfile).toBe(path.join("C:", "Other"));
    expect(error.message).toMatch(/uses another profile \(.*Other\)\. Run `ef stop`, then `ef`\./);
  });

  it("classifyLaunchError maps it to profile_mismatch with that message, not to a retryable code", () => {
    const error = new ProfileMismatchError(path.join("C:", "Other"));
    const classified = classifyLaunchError(error, config);
    expect(classified.code).toBe("profile_mismatch");
    expect(classified.reason).toBe(error.message);
  });
});
