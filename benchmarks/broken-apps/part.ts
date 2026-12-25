// One part of the benchmark, registered by its test file. Every case is in exactly one part, and the files run side by side.
import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { benchmarkCases, PARTS, PARTS_DIR } from "./cases.js";
import {
  openBenchmarkBrowserSession,
  runBenchmarkCase,
  type BenchmarkBrowserSession,
} from "./runner.js";
import type { VariantRunRecord } from "./types.js";

export function registerPart(part: number): void {
  // Every PARTS-th case: each part gets some of every group, so the parts take about the same time.
  const cases = benchmarkCases().filter((_, index) => index % PARTS === part - 1);
  describe.skipIf(cases.length === 0)(`EF Harness broken-apps verification benchmark, part ${String(part)}`, () => {
    let browserSession: BenchmarkBrowserSession;
    const records: VariantRunRecord[] = [];

    beforeAll(async () => {
      browserSession = await openBenchmarkBrowserSession();
    }, 60_000);

    afterAll(async () => {
      await browserSession?.close();
      if (records.length === 0) return;
      fs.mkdirSync(PARTS_DIR, { recursive: true });
      fs.writeFileSync(path.join(PARTS_DIR, `part-${String(part)}.json`), JSON.stringify(records), "utf8");
    });

    if (cases.length === 0) it("has no case under this filter", () => undefined);
    for (const item of cases) {
      it(item.title, async () => {
        const record = await runBenchmarkCase({ app: item.app(), variant: item.variant, browserSession });
        records.push(record);
        expect(record.stages.length).toBe(8);
      }, 120_000);
    }
  });
}
