// The report of a benchmark run: the rates over every case, from the records the parts saved.
import fs from "node:fs";
import path from "node:path";
import type { VariantRunRecord } from "./types.js";

const BASE_JSON = process.env.EF_BENCH_BASE_JSON ?? "";
const REVEAL_HELD_BACK = process.env.EF_BENCH_REVEAL_HELD_BACK === "1";

function pct(num: number, den: number): string {
  return den === 0 ? "0.0%" : `${((num / den) * 100).toFixed(1)}%`;
}

function normalizeMessage(msg: string): string {
  return msg
    .replace(/([A-Za-z0-9._/-]+\.[A-Za-z0-9]+):\d+/g, "$1:*")
    .replace(/127\.0\.0\.1:\d+/g, "127.0.0.1:*")
    .replace(/[A-Za-z]:\\[^\s]+?\\checkout/g, "<checkout>");
}

function stageMessageCounts(record: VariantRunRecord): Map<string, number> {
  const counts = new Map<string, number>();
  for (const stage of record.stages) {
    if (stage.passed) continue;
    for (const msg of stage.messages) {
      const key = `${stage.stage}|${normalizeMessage(msg)}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  return counts;
}

function loadBaseBaselines(localRecords: readonly VariantRunRecord[]): Map<string, Map<string, number>> {
  const map = new Map<string, Map<string, number>>();
  for (const r of localRecords) {
    if (r.split === "base") map.set(r.appId, stageMessageCounts(r));
  }
  if (BASE_JSON && fs.existsSync(BASE_JSON)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(BASE_JSON, "utf8")) as { records?: VariantRunRecord[] };
      for (const r of parsed.records ?? []) {
        if (r.split === "base" && !map.has(r.appId)) map.set(r.appId, stageMessageCounts(r));
      }
    } catch {
      // Ignore invalid baseline path.
    }
  }
  return map;
}

function faultSpecificMessages(
  record: VariantRunRecord,
  baseCounts: Map<string, number> | undefined,
): { readonly stages: string[]; readonly messages: string[] } {
  const base = baseCounts ?? new Map<string, number>();
  const seen = new Map<string, number>();
  const newStages = new Set<string>();
  const newMessages: string[] = [];
  for (const stage of record.stages) {
    if (stage.passed) continue;
    for (const msg of stage.messages) {
      const key = `${stage.stage}|${normalizeMessage(msg)}`;
      const nextCount = (seen.get(key) ?? 0) + 1;
      seen.set(key, nextCount);
      if (nextCount > (base.get(key) ?? 0)) {
        newStages.add(stage.stage);
        newMessages.push(`[${stage.stage}] ${msg}`);
      }
    }
  }
  return { stages: [...newStages], messages: newMessages };
}

export function writeReport(records: readonly VariantRunRecord[], outFile: string, filter: string): void {
  const base = records.filter((r) => r.split === "base");
  const harmless = records.filter((r) => r.split === "harmless");
  const dev = records.filter((r) => r.split === "dev");
  const heldBack = records.filter((r) => r.split === "held_back");
  const newBroken = records.filter((r) => r.split === "new_broken");
  const newCorrect = records.filter((r) => r.split === "new_harmless");

  const baseFalseAlarms = base.filter((r) => r.caught);
  const harmlessFalseAlarms = harmless.filter((r) => r.caught);
  const devCaught = dev.filter((r) => r.caught);
  const heldBackCaught = heldBack.filter((r) => r.caught);
  const allBroken = [...dev, ...heldBack];
  const allBrokenCaught = allBroken.filter((r) => r.caught);
  const allClean = [...base, ...harmless];
  const allFalseAlarms = allClean.filter((r) => r.caught);

  const baselines = loadBaseBaselines(records);
  const devFaultCaught = dev.filter((r) => faultSpecificMessages(r, baselines.get(r.appId)).messages.length > 0);
  const heldBackFaultCaught = heldBack.filter((r) => faultSpecificMessages(r, baselines.get(r.appId)).messages.length > 0);
  const allBrokenFaultCaught = [...devFaultCaught, ...heldBackFaultCaught];

  const byCategory: Record<string, { total: number; rawCaught: number; faultCaught: number; missedIds: string[] }> = {};
  for (const r of dev) {
    const slot = (byCategory[r.category] ??= { total: 0, rawCaught: 0, faultCaught: 0, missedIds: [] });
    slot.total += 1;
    if (r.caught) slot.rawCaught += 1;
    const fsCaught = faultSpecificMessages(r, baselines.get(r.appId)).messages.length > 0;
    if (fsCaught) slot.faultCaught += 1;
    else slot.missedIds.push(r.id);
  }

  const newFaultCaught = newBroken.filter((r) => faultSpecificMessages(r, baselines.get(r.appId)).messages.length > 0);
  const outcomeBroken = records.filter((r) => r.split === "outcome_broken");
  const outcomeCorrect = records.filter((r) => r.split === "outcome_harmless");
  const outcomeCaught = outcomeBroken.filter((r) => faultSpecificMessages(r, baselines.get(r.appId)).messages.length > 0);

  const summary = {
    generatedAt: new Date().toISOString(),
    filter,
    totals: {
      base: { total: base.length, falseAlarms: baseFalseAlarms.length, rate: pct(baseFalseAlarms.length, base.length) },
      harmless: {
        total: harmless.length,
        falseAlarms: harmlessFalseAlarms.length,
        rate: pct(harmlessFalseAlarms.length, harmless.length),
      },
      cleanCombined: {
        total: allClean.length,
        falseAlarms: allFalseAlarms.length,
        rate: pct(allFalseAlarms.length, allClean.length),
      },
      devBroken: {
        total: dev.length,
        caught: devCaught.length,
        faultSpecificCaught: devFaultCaught.length,
        faultSpecificRate: pct(devFaultCaught.length, dev.length),
        helpful: devCaught.filter((r) => r.helpfulForRepair).length,
        rate: pct(devCaught.length, dev.length),
      },
      heldBackBroken: {
        total: heldBack.length,
        caught: heldBackCaught.length,
        faultSpecificCaught: heldBackFaultCaught.length,
        faultSpecificRate: pct(heldBackFaultCaught.length, heldBack.length),
        helpful: heldBackCaught.filter((r) => r.helpfulForRepair).length,
        rate: pct(heldBackCaught.length, heldBack.length),
      },
      newBroken: { total: newBroken.length, caught: newBroken.filter((r) => r.caught).length, faultSpecificCaught: newFaultCaught.length, faultSpecificRate: pct(newFaultCaught.length, newBroken.length) },
      newCorrect: { total: newCorrect.length, falseAlarms: newCorrect.filter((r) => r.caught).length, rate: pct(newCorrect.filter((r) => r.caught).length, newCorrect.length) },
      outcomeBroken: { total: outcomeBroken.length, faultSpecificCaught: outcomeCaught.length, caughtIds: outcomeCaught.map((r) => r.id), missedIds: outcomeBroken.filter((r) => !outcomeCaught.includes(r)).map((r) => r.id) },
      outcomeCorrect: { total: outcomeCorrect.length, falseAlarms: outcomeCorrect.filter((r) => r.caught).length },
      newCaughtIds: newFaultCaught.map((r) => r.id),
      allBroken: {
        total: allBroken.length,
        caught: allBrokenCaught.length,
        faultSpecificCaught: allBrokenFaultCaught.length,
        faultSpecificRate: pct(allBrokenFaultCaught.length, allBroken.length),
        rate: pct(allBrokenCaught.length, allBroken.length),
      },
    },
    devByCategory: byCategory,
    // Keep held-back per-case records sealed unless explicitly revealed at final reporting time.
    records: REVEAL_HELD_BACK ? records : records.filter((r) => r.split !== "held_back"),
  };

  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, JSON.stringify(summary, null, 2), "utf8");

  console.log("\n=== EF VERIFY-PROOF BENCHMARK SUMMARY ===");
  console.log(`Base apps:      ${String(baseFalseAlarms.length)}/${String(base.length)} false alarms (${pct(baseFalseAlarms.length, base.length)})`);
  console.log(`Harmless vars:  ${String(harmlessFalseAlarms.length)}/${String(harmless.length)} false alarms (${pct(harmlessFalseAlarms.length, harmless.length)})`);
  console.log(`Dev broken:     raw=${String(devCaught.length)}/${String(dev.length)} (${pct(devCaught.length, dev.length)}), fault-specific=${String(devFaultCaught.length)}/${String(dev.length)} (${pct(devFaultCaught.length, dev.length)})`);
  console.log(`Held-back:      raw=${String(heldBackCaught.length)}/${String(heldBack.length)} (${pct(heldBackCaught.length, heldBack.length)}), fault-specific=${String(heldBackFaultCaught.length)}/${String(heldBack.length)} (${pct(heldBackFaultCaught.length, heldBack.length)})`);
  console.log(`All broken:     raw=${String(allBrokenCaught.length)}/${String(allBroken.length)} (${pct(allBrokenCaught.length, allBroken.length)}), fault-specific=${String(allBrokenFaultCaught.length)}/${String(allBroken.length)} (${pct(allBrokenFaultCaught.length, allBroken.length)})`);
  console.log(`New broken:     raw=${String(newBroken.filter((r) => r.caught).length)}/${String(newBroken.length)}, fault-specific=${String(newFaultCaught.length)}/${String(newBroken.length)} (${pct(newFaultCaught.length, newBroken.length)})`);
  console.log(`New correct:    ${String(newCorrect.filter((r) => r.caught).length)}/${String(newCorrect.length)} false alarms`);
  console.log(`Outcome broken: fault-specific=${String(outcomeCaught.length)}/${String(outcomeBroken.length)}; missed: ${outcomeBroken.filter((r) => !outcomeCaught.includes(r)).map((r) => r.id).join(", ")}`);
  console.log(`Outcome correct: ${String(outcomeCorrect.filter((r) => r.caught).length)}/${String(outcomeCorrect.length)} false alarms`);
  for (const r of outcomeCorrect.filter((c) => c.caught)) console.log(`  false alarm ${r.id} [${r.caughtBy.join(",")}] ${r.message.slice(0, 300)}`);
  if (newCorrect.some((r) => r.caught)) {
    console.log("New false alarms:", newCorrect.filter((r) => r.caught).map((r) => `${r.id} [${r.caughtBy.join(",")}] ${r.message.slice(0, 300)}`));
  }
  if (baseFalseAlarms.length > 0) {
    console.log("Base false alarms:", baseFalseAlarms.map((r) => `${r.id} [${r.caughtBy.join(",")}] ${r.message.slice(0, 180)}`));
  }
  if (harmlessFalseAlarms.length > 0) {
    console.log("Harmless false alarms:", harmlessFalseAlarms.map((r) => `${r.id} [${r.caughtBy.join(",")}] ${r.message.slice(0, 180)}`));
  }
  console.log(`Saved report to ${outFile}`);
}
