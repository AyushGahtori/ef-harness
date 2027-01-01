// The cases of the benchmark under the filter of this run. No checking code here: the report reads it too.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BENCHMARK_APPS, BENCHMARK_APP_BY_ID } from "./apps/index.js";
import type { BenchmarkApp, BenchmarkVariant } from "./types.js";
import { CHOICE_BROKEN_VARIANTS, CHOICE_CORRECT_VARIANTS } from "./variants-choice.js";
import { DEV_BROKEN_VARIANTS } from "./variants-dev.js";
import { HARMLESS_VARIANTS } from "./variants-harmless.js";
import { HELD_BACK_VARIANTS } from "./variants-held-back.js";
import { NEW_BROKEN_VARIANTS, NEW_CORRECT_VARIANTS } from "./variants-new.js";
import { OUTCOME_BROKEN_VARIANTS, OUTCOME_CORRECT_VARIANTS } from "./variants-outcome.js";

export const PARTS = 4;
export const FILTER = (process.env.EF_BENCH_FILTER ?? "all").toLowerCase();
const ONLY_IDS = process.env.EF_BENCH_IDS
  ? new Set(process.env.EF_BENCH_IDS.split(",").map((s) => s.trim()).filter(Boolean))
  : null;
/** Where the parts save their records: an ignored folder. */
export const PARTS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "test-results", "bench", "parts");

const GROUPS = new Set(FILTER.split(",").map((s) => s.trim()));
const wantsGroup = (name: string): boolean => GROUPS.has("all") || GROUPS.has(name);
const wantsId = (id: string): boolean => ONLY_IDS === null || ONLY_IDS.has(id);

interface Case {
  readonly title: string;
  readonly app: () => BenchmarkApp;
  readonly variant: BenchmarkVariant | null;
}

export function benchmarkCases(): Case[] {
  const of = (label: (variant: BenchmarkVariant) => string, variants: readonly BenchmarkVariant[]): Case[] =>
    variants.filter((variant) => wantsId(variant.id)).map((variant) => ({ title: label(variant), app: () => BENCHMARK_APP_BY_ID.get(variant.appId)!, variant }));
  return [
    ...(wantsGroup("base")
      ? BENCHMARK_APPS.filter((app) => wantsId(`base-${app.id}`) || wantsId(app.id)).map((app) => ({ title: `base: ${app.id}`, app: () => app, variant: null }))
      : []),
    ...(wantsGroup("harmless") ? of((variant) => `harmless: ${variant.id}`, HARMLESS_VARIANTS) : []),
    ...(wantsGroup("dev") ? of((variant) => `dev: ${variant.id}`, DEV_BROKEN_VARIANTS) : []),
    ...(wantsGroup("held_back") ? of((variant) => `held_back: ${variant.id}`, HELD_BACK_VARIANTS) : []),
    ...(wantsGroup("outcome") ? of((variant) => `${variant.split}: ${variant.id}`, [...OUTCOME_BROKEN_VARIANTS, ...OUTCOME_CORRECT_VARIANTS]) : []),
    ...(wantsGroup("new") ? of((variant) => `${variant.split}: ${variant.id}`, [...NEW_BROKEN_VARIANTS, ...NEW_CORRECT_VARIANTS]) : []),
    ...(wantsGroup("choice") ? of((variant) => `${variant.split}: ${variant.id}`, [...CHOICE_BROKEN_VARIANTS, ...CHOICE_CORRECT_VARIANTS]) : []),
  ];
}
