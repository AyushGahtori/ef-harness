import { PerformanceAndScaleCertifier } from "./certifier.js";

async function main(): Promise<void> {
  // By address: the test kit is source only, and this package's own build must not take it in.
  const kit = (await import(new URL("../../../packages/test-kit/src/shipped-start.ts", import.meta.url).href)) as { measureShippedStart(): Promise<{ medianMs: number }> };
  const certifier = new PerformanceAndScaleCertifier({ measureBoot: async () => (await kit.measureShippedStart()).medianMs });
  const result = await certifier.runAll();
  process.stdout.write(result.markdown);
  process.stdout.write("\n");
  process.stdout.write(`${JSON.stringify(result.scorecard, null, 2)}\n`);
  process.exit(result.exitCode);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});