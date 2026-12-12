import { describe, expect, it } from "vitest";
import { filesForTask } from "../../../../packages/planner/src/phase0/foundation-files.js";

const manifest = (stack: string) =>
  JSON.parse(filesForTask("P0.1", "web_saas", stack)["package.json"] ?? "{}") as {
    dependencies: Record<string, string>;
    devDependencies: Record<string, string>;
  };

describe("initialise step", () => {
  it("installs the stack the architecture chose", () => {
    const pkg = manifest("Shop\nFrontend: Next.js 15 with Tailwind\nAuth: Firebase\nTests: Vitest");
    expect(Object.keys(pkg.dependencies)).toEqual(expect.arrayContaining(["next", "react", "tailwindcss", "firebase"]));
    expect(Object.keys(pkg.devDependencies)).toEqual(expect.arrayContaining(["typescript", "vitest"]));
  });

  it("does not add Next.js because a decision says the word next", () => {
    expect(manifest("The next step after checkout is email. Plain Node server.").dependencies).not.toHaveProperty("next");
  });
});
