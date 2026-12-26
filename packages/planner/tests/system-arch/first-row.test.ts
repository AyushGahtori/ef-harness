// covers: AREA-PLAN — every list a person picks from, and every account, has a way its first row comes to exist
import { describe, expect, it } from "vitest";
import { isSoftKeyCode, skeletonKeyViolations } from "../../src/system-arch/skeleton-keys.js";

const text = (name: string, nullable = false) => ({ name, type: "text", nullable, max_length: 80 });
const post = (id: string, route: string) => ({ id: `contract:${id}`, producer: "F-A", consumers: [], schema: "", method: "POST", route, request_type: "{}", response_type: "{}", statuses: [{ code: 401, when: "x" }] });
const entity = (table: string, first_row?: string, fields = [text("id"), text("name")]) => ({ id: `entity:${table}`, table, owner: "F-A", fields, relations: [], ...(first_row === undefined ? {} : { first_row }) });
const account = (first_row?: string) => entity("staff_accounts", first_row, [text("id"), text("password_hash", true)]);
const missing = (entities: unknown[], contracts: unknown[] = []): string[] =>
  skeletonKeyViolations({ entities, contracts, rules: [], conventions: [], routes: [], env_manifest: [], auth: { model: "", tenant: "", session: "" } } as never)
    .filter((item) => item.code === "first_row_missing")
    .flatMap((item) => [...item.ids]);

const salon = [post("auth-session", "/api/staff/sign-in"), post("staff-first-password", "/api/staff/first-password"), post("create-booking", "/api/bookings")];

describe("the first row of a table", () => {
  it("is asked for when nothing makes one: a salon without hairdressers and staff accounts", () => {
    expect(missing([entity("hairdressers"), account(), entity("bookings"), entity("staff_sessions")], salon)).toEqual(["entity:hairdressers", "entity:staff_accounts"]);
  });

  it("does not come from setting a password, or from a contract that does not exist", () => {
    expect(missing([account("contract:staff-first-password"), entity("hairdressers", "contract:add-hairdresser")], salon)).toEqual(["entity:staff_accounts", "entity:hairdressers"]);
  });

  it("comes from a contract that adds it, or from rows the first start saves", () => {
    const more = [...salon, post("add-hairdresser", "/api/hairdressers")];
    expect(missing([entity("hairdressers", "contract:add-hairdresser"), account("start: one account with the role salon_owner and no password")], more)).toEqual([]);
    expect(missing([entity("hairdressers", "start: Latte")], more)).toEqual([]);
    expect(missing([entity("hairdressers", "start: ")], more)).toEqual(["entity:hairdressers"]);
  });

  it("is repaired, but never stops a plan", () => {
    expect(isSoftKeyCode("first_row_missing")).toBe(true);
  });
});
