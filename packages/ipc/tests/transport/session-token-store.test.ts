// covers: AREA-IPC — session token store: per-user pipe name, token replacement on daemon start
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  LocalSecretRedactor,
  SessionTokenStore,
  createRedactingLogger,
  currentUserSid,
  readFileAccessSddl,
  sanitizeUserName,
  securityTrustees,
  timingSafeTokenEqual,
  userPipePath,
  warmWindowsSecurity,
} from "../../src/transport/index.js";
import { useFakeWindowsSecurity } from "../support/fake-security-host.js";
useFakeWindowsSecurity();

const directories: string[] = [];

beforeAll(async () => {
  await warmWindowsSecurity();
}, 30_000);

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => fs.promises.rm(directory, { recursive: true, force: true })));
});

async function tempDir(): Promise<string> {
  const directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), "ef-token-"));
  directories.push(directory);
  return directory;
}

describe("transport SessionTokenStore", () => {
  it("builds the per-user pipe name", () => {
    expect(sanitizeUserName("DOMAIN\\Ayush")).toBe("DOMAIN_Ayush");
    expect(sanitizeUserName("***")).toBe("user");
    const pipe = userPipePath("Ayush");
    expect(pipe.includes("efharness-Ayush")).toBe(true);
    if (process.platform === "win32") expect(pipe.startsWith("\\\\.\\pipe\\")).toBe(true);
  });


  it("replaces the token file when a new daemon starts", async () => {
    const directory = await tempDir();
    const first = new SessionTokenStore({ directory });
    const original = await first.start();
    const second = new SessionTokenStore({ directory });
    const rotated = await second.start();
    expect(rotated).not.toBe(original);
    expect(await second.readFromDisk()).toBe(rotated);
    first.close();
    second.close();
  });
});
