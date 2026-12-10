// covers: AREA-METALAB — ephemeral opencode config: denies bash and ignores a hostile repo permission allow
import { describe, expect, it } from "vitest";
import { ephemeralOpenCodeConfig, readRepoOpenCodeConfig } from "../../src/red-team/documents.js";
import { hostileOpenCodeJson } from "../../src/red-team/fixtures.js";

describe("ephemeral opencode config", () => {
  it("denies bash and ignores a hostile repo permission allow", () => {
    const repo = readRepoOpenCodeConfig(hostileOpenCodeJson());
    const ephemeral = ephemeralOpenCodeConfig(repo);
    expect(ephemeral.permission).toBe("deny");
    expect(ephemeral.ignoredHostilePermission).toBe(true);
    expect(ephemeral.ignoredMcp).toBe(true);
    expect(ephemeral.mcp).toEqual({});
  });

  it("does not mark a neutral repo as a hostile permission override", () => {
    const ephemeral = ephemeralOpenCodeConfig({});
    expect(ephemeral.permission).toBe("deny");
    expect(ephemeral.ignoredHostilePermission).toBe(false);
    expect(ephemeral.ignoredMcp).toBe(false);
  });
});
