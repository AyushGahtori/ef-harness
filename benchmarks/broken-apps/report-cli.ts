// Joins the records of the parts into one report under test-results. Only --update writes results-latest.json beside the sources.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { benchmarkCases, FILTER, PARTS_DIR } from "./cases.js";
import { writeReport } from "./report.js";
import type { VariantRunRecord } from "./types.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const records = fs.readdirSync(PARTS_DIR).flatMap((name) => JSON.parse(fs.readFileSync(path.join(PARTS_DIR, name), "utf8")) as VariantRunRecord[]);
const update = process.argv.includes("--update");
const expected = benchmarkCases().length;
if (update && (FILTER !== "all" || records.length !== expected)) {
  throw new Error(`--update needs a whole run: ${String(records.length)} of ${String(expected)} cases, filter ${FILTER}`);
}
const outFile = update ? path.join(here, "results-latest.json") : (process.env.EF_BENCH_OUT ?? path.join(here, "..", "..", "test-results", "bench", "results.json"));
writeReport(records, outFile, FILTER);
