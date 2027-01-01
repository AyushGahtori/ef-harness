// Opt-in live check: one real look-up at Wikipedia with EF's own reader, printed. Build first (tsc -b).
//   node scripts/ci/wikipedia-live.mjs ["kind of product"]
import { readWikipedia } from "../../apps/daemon/dist/pipeline/wikipedia.js";

const kind = process.argv[2] ?? "bakery order app";
try {
  const pages = await readWikipedia(kind, AbortSignal.timeout(30_000));
  for (const page of pages) console.log(`${page.title}\n${page.url}\n${page.text.slice(0, 400)}\n`);
  console.log(`${String(pages.length)} page(s) for "${kind}".`);
  if (pages.length === 0) process.exitCode = 1;
} catch (error) {
  console.error(`The look-up failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
