// covers: AREA-AUDIT — a setting only a test reads is no setting of the app
import { expect, it } from "vitest";
import { scanEnvExample } from "../../src/final-audit/repo-scan.js";

it("asks for the example only of settings the app itself reads", () => {
  const read = (path: string) => scanEnvExample([{ path, content: "const file = process.env.DATABASE_FILE;\n" }] as never, 1n).length;
  expect(read("src/server.ts")).toBe(1);
  for (const path of ["e2e/journey.spec.ts", "tests/a.ts", "src/a.test.ts"]) expect(read(path), path).toBe(0);
});
