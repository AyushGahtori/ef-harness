// covers: AREA-PLAN — an app with a password sign-in is designed with a way back for who forgot it, and it is tried
import { describe, expect, it } from "vitest";
import { passwordSteps, strengthenJourney } from "../../src/feature-plan/journey-coverage.js";
import type { JourneyStep } from "../../src/feature-plan/journey-steps.js";
import { parseArchitectOutput } from "../../src/system-arch/architect-schema.js";
import { navPlan } from "../../src/system-arch/nav.js";
import { passwordRecoveryViolations } from "../../src/system-arch/password-recovery.js";
import { isSoftKeyCode, skeletonKeyViolations } from "../../src/system-arch/skeleton-keys.js";
import type { SystemSkeleton } from "../../src/system-arch/types.js";
import { kitchenJson } from "./kitchen-fixture.js";

const base = ((): SystemSkeleton => {
  const result = parseArchitectOutput(kitchenJson());
  if (result.kind !== "skeleton") throw new Error("the fixture did not parse");
  return result.skeleton;
})();

type Contract = SystemSkeleton["contracts"][number];
const contract = (id: string, route: string, request_type: string, codes: number[] = [], method = "POST"): Contract =>
  ({ ...base.contracts[0]!, id: `contract:${id}`, method, route, request_type, statuses: codes.map((code) => ({ code, when: "x" })) });
const column = (name: string, enumOf?: string[]) => ({ name, type: "text", nullable: false, ...(enumOf ? { enum: enumOf } : {}) });
const table = (name: string, fields: ReturnType<typeof column>[]) => ({ ...base.entities[0]!, id: `entity:${name}`, table: name, fields });
const screen = (route: string, ...calls: string[]) => ({ route, purpose: route, states: ["ready"], calls: calls.map((id) => `contract:${id}`), owner: "F-Menu" });

const SIGN_IN = contract("sign-in", "/api/login", "{ email: string; password: string }", [200, 401]);
const SETUP = contract("setup", "/api/setup", "{ email: string; password: string }", [201, 409]);
const SESSIONS = table("sessions", [column("token_hash"), column("account_id"), column("expires_at")]);
const owner = table("accounts", [column("id"), column("email"), column("password_hash")]);
const staff = table("staff", [column("id"), column("email"), column("password_hash"), column("role", ["admin", "helper"])]);
const CHANGE = contract("change", "/api/password", "{ currentPassword: string; newPassword: string }", [200, 400, 401], "PUT");
const MAKE = contract("make-reset", "/api/password-resets", "{ accountId: string }", [201, 401, 403]);
const USE = contract("use-reset", "/api/password-resets/use", "{ code: string; newPassword: string }", [200, 400]);

const design = (contracts: Contract[], entities: ReturnType<typeof table>[], screens = [screen("/login", "sign-in")], env: string[] = []): SystemSkeleton =>
  ({ ...base, contracts, entities, screens, env_manifest: env.map((name) => ({ name, required: true, description: "x" })) });
const missing = (skeleton: SystemSkeleton): string => passwordRecoveryViolations(skeleton).map((item) => item.message).join(" ");

describe("a password sign-in without a way back is sent for repair", () => {
  it("asks a single owner for changing the password, and nothing about codes", () => {
    const said = missing(design([SIGN_IN, SETUP], [owner, SESSIONS]));
    expect(said).toContain("currentPassword");
    expect(said).not.toContain("password-resets");
    expect(said).toContain("npm run reset-password");
    const complete = design([SIGN_IN, SETUP, CHANGE], [owner, SESSIONS], [screen("/login", "sign-in"), screen("/account", "change")]);
    expect(missing(complete)).toBe("");
    const [found] = skeletonKeyViolations(design([SIGN_IN, SETUP], [owner, SESSIONS])).filter((item) => item.code === "password_recovery_missing");
    expect(found).toBeDefined();
    // Asked for, never a reason to refuse a plan.
    expect(isSoftKeyCode(found!.code)).toBe(true);
  });

  it("asks an app whose accounts somebody manages for one-time reset codes too", () => {
    const said = missing(design([SIGN_IN, SETUP, CHANGE], [staff, SESSIONS], [screen("/login", "sign-in"), screen("/account", "change")]));
    expect(said).toContain("POST /api/password-resets");
    expect(said).toContain("/reset-password");
    const complete = design([SIGN_IN, SETUP, CHANGE, MAKE, USE], [staff, SESSIONS], [screen("/login", "sign-in"), screen("/account", "change"), screen("/staff", "make-reset"), screen("/reset-password", "use-reset")]);
    expect(missing(complete)).toBe("");
    // Managed also when no role says so: a signed-in person adds the accounts.
    const invites = contract("add-person", "/api/staff", "{ email: string }", [201, 401]);
    expect(missing(design([SIGN_IN, CHANGE, invites], [owner, SESSIONS], [screen("/account", "change")]))).toContain("password-resets");
    // A link sent by e-mail is asked for by anyone, only where a mail service is there.
    const byMail = contract("forgot", "/api/password-resets", "{ email: string }", [200]);
    const mailed = [screen("/login", "sign-in"), screen("/account", "change"), screen("/forgot", "forgot"), screen("/reset-password", "use-reset")];
    expect(missing(design([SIGN_IN, CHANGE, byMail, USE], [staff, SESSIONS], mailed))).toContain("reset code");
    expect(missing(design([SIGN_IN, CHANGE, byMail, USE], [staff, SESSIONS], mailed, ["SMTP_URL"]))).toBe("");
  });

  it("names the columns the ready-made code needs", () => {
    const said = missing(design([SIGN_IN, CHANGE], [table("accounts", [column("id"), column("pass_hash")])], [screen("/account", "change")]));
    expect(said).toContain('"password_hash"');
    expect(said).toContain("expires_at");
  });

  it("says nothing without a password sign-in of the app's own", () => {
    expect(missing(design([contract("list", "/api/tasks", "{}", [200], "GET")], [owner]))).toBe("");
    expect(missing(design([contract("google", "/api/login", "{ idToken: string }", [200, 401])], [table("users", [column("id"), column("google_id")])]))).toBe("");
    expect(missing({ ...design([SIGN_IN], [owner]), auth: { ...base.auth, model: "none" } })).toBe("");
    expect(missing(design([SIGN_IN], [table("settings", [column("id")])], [], ["ADMIN_PASSWORD"]))).toBe("");
  });

  it("does not take the page that uses a reset code for the sign-in, nor its words for a way to make the first account", () => {
    const nav = navPlan([screen("/reset-password", "use-reset"), screen("/enter", "sign-in")], [contract("use-reset", "/api/password-resets/use", "{ code: string; password: string }", [200, 400]), SIGN_IN]);
    expect(nav.entrances).toEqual(["/enter"]);
    const resetOnly = { ...design([SIGN_IN, USE], [owner, SESSIONS], [{ ...screen("/login", "sign-in"), purpose: "password sign-in" }, { ...screen("/reset-password", "use-reset"), purpose: "Choose a new password with a reset code" }]), routes: [] };
    expect(skeletonKeyViolations(resetOnly).map((item) => item.code)).toContain("account_never_created");
  });
});

describe("the journey really tries it", () => {
  const asPlanned = (item: Contract) => ({ id: item.id, title: item.id, entryPoint: "x", schemaName: "x", route: item.route!, method: item.method!, requestType: item.request_type!, statuses: item.statuses!.map((status) => ({ code: status.code, when: status.when, errorCode: "" })) });
  const contracts = [SIGN_IN, SETUP, CHANGE, USE].map(asPlanned);
  const journey: JourneyStep[] = [
    { do: "request", method: "POST", path: "/api/setup", body: '{"email":"a@b.test","password":"first-password"}' },
    { do: "expectStatus", status: 201 },
    { do: "request", method: "POST", path: "/api/login", body: '{"email":"a@b.test","password":"first-password"}' },
    { do: "expectStatus", status: 200 },
  ];

  it("changes the password, finds the old one refused and the new one taken, and a made-up code refused", () => {
    const added = passwordSteps(journey, contracts).map((step) => (step.do === "request" ? `${step.method} ${step.path} ${step.body!}` : step.do === "expectStatus" ? String(step.status) : step.do));
    expect(added).toEqual([
      'POST /api/login {"email":"a@b.test","password":"first-password"}', "200",
      'PUT /api/password {"currentPassword":"first-password","newPassword":"first-password-changed"}', "200",
      'POST /api/login {"email":"a@b.test","password":"first-password"}', "401",
      'POST /api/login {"email":"a@b.test","password":"first-password-changed"}', "200",
      'POST /api/password-resets/use {"code":"AAAAA-AAAAA-AAAAA-AAAAA","newPassword":"not-a-real-password-1"}', "400",
    ]);
  });

  it("comes after the journey's own steps and the proofs that follow from them", () => {
    const pressed: JourneyStep[] = [...journey, { do: "fill", target: "Title", value: "Milk" }, { do: "click", target: "Add" }, { do: "expectText", text: "Milk" }];
    const made = strengthenJourney([{ text: "A person adds a task and it is still there after closing the page." } as never], pressed, { contracts });
    expect(made.slice(pressed.length, pressed.length + 2)).toEqual([{ do: "reload" }, { do: "expectText", text: "Milk" }]);
    expect(made.slice(pressed.length + 2)).toEqual(passwordSteps(pressed, contracts));
  });

  it("adds nothing it cannot be sure of", () => {
    expect(passwordSteps([], contracts)).toEqual([]);
    expect(passwordSteps(journey, [asPlanned(SIGN_IN)])).toEqual([]);
    // No sign-in of the journey's own that works: nothing to change.
    expect(passwordSteps(journey.slice(0, 2), [asPlanned(SIGN_IN), asPlanned(CHANGE)])).toEqual([]);
  });
});
