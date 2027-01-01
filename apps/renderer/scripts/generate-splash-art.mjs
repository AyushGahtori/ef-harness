// Writes the opening screen's pixel art from the Reef's sprites (see src/ocean/splash-art.ts).
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const esbuild = require("esbuild");
const rendererRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const built = await esbuild.build({
  absWorkingDir: rendererRoot,
  entryPoints: ["src/ocean/splash-art.ts"],
  bundle: true,
  format: "esm",
  platform: "neutral",
  write: false,
});
const source = built.outputFiles[0].text;
const { splashArtSource, SPLASH_ART_FILE } = await import(`data:text/javascript;base64,${Buffer.from(source).toString("base64")}`);
fs.writeFileSync(path.resolve(rendererRoot, "..", "..", SPLASH_ART_FILE), splashArtSource());
console.log(`wrote ${SPLASH_ART_FILE}`);
