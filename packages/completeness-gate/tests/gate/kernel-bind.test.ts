// covers: AREA-SPEC — kernel binds: the name registry audit returns unregistered and foreign-owned names
import { afterEach, describe, expect, it } from "vitest";
import { createNameRegistryService, openMemoryStateDb } from "@ef-harness/db";
import { bindNameRegistryService } from "../../src/gate/index.js";

const open: ReturnType<typeof openMemoryStateDb>[] = [];

afterEach(() => {
  for (const db of open.splice(0)) db.close();
});

describe("kernel binds", () => {
  it("calls NameRegistryService.auditCodeNamesAgainstRegistry and returns gate failures", () => {
    const db = openMemoryStateDb();
    open.push(db);
    const service = createNameRegistryService(db);
    service.allocateFeaturePrefix({ kind: "env_var", prefix: "APP_", feature: "F12" });
    service.allocateFeaturePrefix({ kind: "env_var", prefix: "BILL_", feature: "F13" });
    service.publishNode({
      id: "T02",
      nodeKind: "task",
      title: "Kitchen",
      feature: "F12",
      names: [{ kind: "env_var", value: "APP_MODE" }],
    });
    service.publishNode({
      id: "T13",
      nodeKind: "task",
      title: "Billing",
      feature: "F13",
      names: [{ kind: "env_var", value: "BILL_MODE" }],
    });
    const registry = bindNameRegistryService(service);
    expect(
      registry.auditCodeNamesAgainstRegistry(
        [{ kind: "env_var", value: "APP_MODE", file: "src/kitchen/env.ts", line: 2 }],
        "F12",
      ),
    ).toEqual([]);
    expect(
      registry.auditCodeNamesAgainstRegistry(
        [{ kind: "env_var", value: "APP_MISSING", file: "src/kitchen/env.ts", line: 4 }],
        "F12",
      ),
    ).toEqual([
      {
        kind: "env_var",
        value: "APP_MISSING",
        reason: "unregistered",
        file: "src/kitchen/env.ts",
        line: 4,
        owner: null,
      },
    ]);
    expect(
      registry.auditCodeNamesAgainstRegistry(
        [{ kind: "env_var", value: "BILL_MODE", file: "src/kitchen/env.ts", line: 6 }],
        "F12",
      ),
    ).toEqual([
      expect.objectContaining({
        reason: "foreign_owned",
        file: "src/kitchen/env.ts",
        line: 6,
        owner: "F13",
      }),
    ]);
  });
});
