// Large packages the backend needs only for some jobs. A static import reads and compiles them at every start (typescript
// alone is 9 MB: 200 of 630 ms, measured), so in a bundle `import ts from "typescript"` gets an object with the same names,
// and the package is loaded when the first one is read.
import { createRequire } from "node:module";
import path from "node:path";

/** CommonJS packages the sources import only by default import (`import ts from`), so one object can stand for them. */
export const LAZY_PACKAGES = ["typescript", "axe-core"];

const NAMESPACE = "ef-lazy";

/** Put it before a plugin that resolves these packages itself: the require() inside the stand-in still goes there. */
export function lazyPackagesPlugin(packages = LAZY_PACKAGES) {
  const names = packages.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  return {
    name: "ef-lazy-packages",
    setup(build) {
      build.onResolve({ filter: new RegExp(`^(?:${names})$`) }, async (args) => {
        if (args.kind !== "import-statement" || args.namespace === NAMESPACE) return undefined;
        // The same package can be installed in two versions: each importer keeps its own.
        const found = createRequire(path.join(args.resolveDir, "noop.js")).resolve(args.path);
        return { path: found, namespace: NAMESPACE, pluginData: { name: args.path, resolveDir: args.resolveDir } };
      });
      build.onLoad({ filter: /.*/, namespace: NAMESPACE }, (args) => {
        const exported = Object.keys(createRequire(args.path)(args.path));
        return {
          resolveDir: args.pluginData.resolveDir,
          loader: "js",
          contents: [
            "let real;",
            `const load = () => (real ??= require(${JSON.stringify(args.pluginData.name)}));`,
            "const lazy = {};",
            `for (const name of ${JSON.stringify(exported)}) Object.defineProperty(lazy, name, { enumerable: true, get: () => load()[name] });`,
            "export default lazy;",
          ].join("\n"),
        };
      });
      // A named or namespace import would find nothing on the stand-in and fail only when the code runs.
      build.onEnd((result) => {
        const wrong = result.warnings.filter((warning) => warning.id === "import-is-undefined" && warning.text.includes(NAMESPACE));
        if (wrong.length > 0) throw new Error(`import these packages by default import only: ${wrong.map((w) => `${w.location?.file ?? "?"}: ${w.text}`).join("; ")}`);
      });
    },
  };
}
