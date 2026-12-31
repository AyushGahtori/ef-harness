// covers: AREA-CONN — a primer stores the shared prefix once, before the sibling calls, and only on per-token API routes
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openProjectStateDb } from "@ef-harness/db/state-db/project-state-db.js";
import { tempDir } from "@ef-harness/test-kit/temp.js";
import { PRIMER_MIN_SHARED_TOKENS, estimateTokens, primedGate, shouldPrime } from "../../src/models/cache-primer.js";
import type { GatewayRole, GatewayTurnInput, GatewayTurnResult } from "../../src/models/model-gateway.js";
import { ModelSessions, type SessionGateway } from "../../src/models/model-session.js";
import { ModelSessionStore, hasSessionTables, sessionDbFromWriter } from "../../src/models/model-session-store.js";

const dirs: string[] = [];
const closers: Array<() => void> = [];
afterEach(() => {
  for (const close of closers.splice(0)) close();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

/** A role prompt long enough that the shared prefix clears the primer threshold (about 4 characters per token). */
const LONG_ROLE = "Plan the work carefully and name every risk. ".repeat(Math.ceil((PRIMER_MIN_SHARED_TOKENS * 4) / 44) + 4);

function sessionFor(gateway: SessionGateway, rolePrompt: string) {
  const rootDir = tempDir("ef-cache-primer");
  dirs.push(rootDir);
  const db = openProjectStateDb({ projectId: "primer", rootDir });
  closers.push(() => {
    if (!db.isClosed()) db.close();
  });
  const sessionDb = sessionDbFromWriter(db.writer);
  if (!hasSessionTables(sessionDb)) throw new Error("session tables missing");
  const store = new ModelSessionStore(sessionDb, () => 1);
  return new ModelSessions(gateway, store).open({
    projectId: "primer",
    stage: "task-author",
    key: "tasks",
    revision: "r1",
    role: "taskAuthor" as GatewayRole,
    rolePrompt,
    stageGuide: "guide",
  });
}

const result = { text: "{}", usage: { inputTokens: 1, outputTokens: 1, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, reasoningTokens: 0 } } as unknown as GatewayTurnResult;

function gatewayWith(options: { perToken?: boolean; reject?: unknown } = {}) {
  const completeRoleTurn = vi.fn(async (_role: GatewayRole, _input: GatewayTurnInput) => {
    if (options.reject !== undefined) throw options.reject;
    return result;
  });
  const gateway: SessionGateway = {
    completeRoleTurn,
    ...(options.perToken === undefined ? {} : { canPrimeCache: () => options.perToken === true }),
  };
  return { gateway, completeRoleTurn };
}

describe("shouldPrime", () => {
  it("needs three siblings and a shared prefix of at least 2048 tokens on a per-token route", () => {
    const big = "x".repeat(PRIMER_MIN_SHARED_TOKENS * 4);
    expect(estimateTokens(big)).toBe(PRIMER_MIN_SHARED_TOKENS);
    expect(shouldPrime({ siblings: 3, sharedText: big, perTokenRoute: true })).toBe(true);
    expect(shouldPrime({ siblings: 2, sharedText: big, perTokenRoute: true })).toBe(false);
    expect(shouldPrime({ siblings: 3, sharedText: big.slice(4), perTokenRoute: true })).toBe(false);
    expect(shouldPrime({ siblings: 9, sharedText: big, perTokenRoute: false })).toBe(false);
  });
});

describe("primedGate", () => {
  it("runs the primer once and makes every caller wait for that run", async () => {
    let finish: (value: boolean) => void = () => {};
    const prime = vi.fn(() => new Promise<boolean>((resolve) => (finish = resolve)));
    const gate = primedGate(prime);
    const order: string[] = [];
    const callers = [gate(), gate(), gate()].map((wait, i) => wait.then(() => order.push(`sibling ${i}`)));
    await Promise.resolve();
    expect(prime).toHaveBeenCalledTimes(1);
    expect(order).toEqual([]);
    finish(true);
    await Promise.all(callers);
    expect(order).toHaveLength(3);
  });

  it("lets the siblings run when the primer fails", async () => {
    const gate = primedGate(() => Promise.reject(new Error("boom")));
    await expect(gate()).resolves.toBeUndefined();
  });
});

describe("ModelSession.primeCache", () => {
  it("sends one call with no new message and one token of output, and leaves the history alone", async () => {
    const { gateway, completeRoleTurn } = gatewayWith({ perToken: true });
    const session = sessionFor(gateway, LONG_ROLE);
    const before = session.history().length;
    await expect(session.primeCache({ siblings: 3 })).resolves.toBe(true);
    expect(completeRoleTurn).toHaveBeenCalledTimes(1);
    const [role, input] = completeRoleTurn.mock.calls[0]!;
    expect(role).toBe("taskAuthor");
    expect(input.messages).toEqual([]);
    expect(input.layout?.volatile).toEqual([]);
    expect(input.maxOutputTokens).toBe(1);
    expect(input.reasoningEffort).toBe("off");
    expect(input.cachePrimer).toBe(true);
    expect(session.history()).toHaveLength(before);
  });

  it("sends nothing with fewer than three siblings, a short prefix, or a route that is not per token", async () => {
    const perToken = gatewayWith({ perToken: true });
    await expect(sessionFor(perToken.gateway, LONG_ROLE).primeCache({ siblings: 2 })).resolves.toBe(false);
    await expect(sessionFor(perToken.gateway, "short role").primeCache({ siblings: 5 })).resolves.toBe(false);
    expect(perToken.completeRoleTurn).not.toHaveBeenCalled();

    const subscription = gatewayWith({ perToken: false });
    await expect(sessionFor(subscription.gateway, LONG_ROLE).primeCache({ siblings: 5 })).resolves.toBe(false);
    const unknown = gatewayWith();
    await expect(sessionFor(unknown.gateway, LONG_ROLE).primeCache({ siblings: 5 })).resolves.toBe(false);
    expect(subscription.completeRoleTurn).not.toHaveBeenCalled();
    expect(unknown.completeRoleTurn).not.toHaveBeenCalled();
  });

  it("reports a failed primer to the caller and returns false, without throwing", async () => {
    const failure = new Error("provider unavailable");
    const { gateway } = gatewayWith({ perToken: true, reject: failure });
    const onFailure = vi.fn();
    const session = sessionFor(gateway, LONG_ROLE);
    await expect(session.primeCache({ siblings: 3, onFailure })).resolves.toBe(false);
    expect(onFailure).toHaveBeenCalledWith(failure);
  });
});
