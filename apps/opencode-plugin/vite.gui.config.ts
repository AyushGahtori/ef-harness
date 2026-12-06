import { gui } from "@opencode/plugin/gui/vite";
import { defineConfig } from "vite";

// The GUI part (fusion plan section 7): OpenCode's own `gui()` preset compiles the Solid window code and writes one
// CommonJS file, `dist/gui-experimental.cjs`, with solid-js, effect, @opencode/*, Electron and Node built-ins left to
// the app. `pnpm run build:gui` (see package.proposed.json).
export default defineConfig({
  plugins: [gui({ entry: "src/gui/index.tsx", outFile: "dist/gui-experimental.cjs" })],
  build: { minify: false, sourcemap: false },
});
