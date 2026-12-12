// Marks a completed plugin build. `ef` compares the sources with this file, not with the outputs: tsc leaves an
// output it did not change untouched, so the oldest output stays older than the sources and every launch rebuilt.
import fs from "node:fs";

fs.writeFileSync(new URL("../dist/.ef-built", import.meta.url), `${new Date().toISOString()}\n`);
