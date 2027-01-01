// covers: AREA-PLAN — settings the owner need not give, a stored place for "only once", and field limits
import { describe, expect, it } from "vitest";
import { parseArchitectOutput } from "../../src/system-arch/architect-schema.js";
import { skeletonKeyViolations } from "../../src/system-arch/skeleton-keys.js";
import { skeletonDraft } from "../../src/system-arch/persist-skeleton.js";
import type { SystemSkeleton } from "../../src/system-arch/types.js";
import { kitchenJson } from "./kitchen-fixture.js";

/** The architect's raw answer, as the tests reshape it before it is read. */
interface RawList extends Record<string, unknown> {
  id?: string;
}
interface Raw {
  entities: RawList[];
  contracts: RawList[];
  feature_map: RawList[];
  env_manifest: RawList[];
  screens: RawList[];
  routes: RawList[];
  rules: unknown[];
  conventions: unknown[];
  auth: { session: string; model: string };
  [key: string]: unknown;
}

function parsed(change: (raw: Raw) => void): SystemSkeleton {
  const raw = JSON.parse(kitchenJson()) as Raw;
  change(raw);
  const result = parseArchitectOutput(JSON.stringify(raw));
  if (result.kind !== "skeleton") throw new Error(JSON.stringify(result).slice(0, 500));
  return result.skeleton;
}
const codes = (change: (raw: Raw) => void): string[] => skeletonKeyViolations(parsed(change)).map((item) => item.code);

/** A small to-do app: one table and one way to add to it. */
const todo = (raw: Raw, request: string, title: Record<string, unknown>, more: Record<string, unknown>[] = []): void => {
  const owner = raw.feature_map[0].id as string;
  raw.entities.push({
    id: "entity:Todo", table: "todos", owner, relations: [],
    fields: [{ name: "id", type: "text", nullable: false, unique: true }, { name: "title", type: "text", nullable: false, ...title }, { name: "created_at", type: "text", nullable: false }, ...more],
  });
  raw.contracts.push({ id: "contract:add-todo", producer: owner, consumers: [owner], schema: "adds a to-do", method: "POST", route: "/api/todos", request_type: request });
};

describe("settings", () => {
  it("are required only when the owner alone can give the value", () => {
    const names = ["DATABASE_PATH", "PORT", "OWNER_SESSION_TTL_HOURS", "STRIPE_API_KEY", "SERVICE_KEY_FILE"];
    const env = parsed((raw) => void (raw.env_manifest = names.map((name) => ({ name, required: true, description: "text" })))).env_manifest;
    expect(env.map((item) => [item.name, item.required])).toEqual([
      ["DATABASE_PATH", false], ["PORT", false], ["OWNER_SESSION_TTL_HOURS", false], ["STRIPE_API_KEY", true], ["SERVICE_KEY_FILE", true],
    ]);
    expect(env[0]!.description).toContain("default");
  });

  it("keeps a file or path only the owner has as required", () => {
    const names = ["GOOGLE_SERVICE_ACCOUNT_FILE", "IMPORT_FILE", "CUSTOMER_DATA_IMPORT_PATH", "MENU_PATH", "UPLOAD_DIR", "SQLITE_FILE"];
    const env = parsed((raw) => void (raw.env_manifest = names.map((name) => ({ name, required: true, description: "text" })))).env_manifest;
    expect(env.filter((item) => item.required).map((item) => item.name)).toEqual(["GOOGLE_SERVICE_ACCOUNT_FILE", "IMPORT_FILE", "CUSTOMER_DATA_IMPORT_PATH", "MENU_PATH"]);
  });
});

describe("a request that must happen once", () => {
  const keyed = "{ title: string; idempotencyKey: string }";
  const stored = [{ name: "idempotency_key", type: "text", nullable: true, unique: true }];

  it("needs a stored, unique place for its key", () => {
    expect(codes((raw) => todo(raw, keyed, { max_length: 80 }))).toContain("idempotency_not_stored");
    expect(codes((raw) => todo(raw, keyed, { max_length: 80 }, [{ name: "idempotency_key", type: "text", nullable: true }]))).toContain("idempotency_not_stored");
    expect(codes((raw) => todo(raw, keyed, { max_length: 80 }, stored))).not.toContain("idempotency_not_stored");
  });

  it("raises nothing for an app without keys", () => {
    expect(codes((raw) => todo(raw, "{ title: string }", { max_length: 80 }))).not.toContain("idempotency_not_stored");
  });
});

describe("text a person types", () => {
  it("has its limit in the design", () => {
    expect(codes((raw) => todo(raw, "{ title: string }", {}))).toContain("field_limit_missing");
    const limited = codes((raw) => todo(raw, "{ title: string; createdAt: string }", { max_length: 80 }));
    expect(limited).not.toContain("field_limit_missing");
  });
});

describe("a column's length limit", () => {
  it("is still on the column once the architecture is stored", () => {
    const graph = skeletonDraft(parsed((raw) => todo(raw, "{ title: string }", { max_length: 80 })), new Set());
    const fields = graph.nodes.find((one) => one.id === "entity:Todo")!.fields as { columns: Record<string, unknown>[] };
    expect(fields.columns.find((column) => column["name"] === "title")).toMatchObject({ max_length: 80 });
  });
});
