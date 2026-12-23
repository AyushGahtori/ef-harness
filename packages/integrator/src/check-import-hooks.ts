/**
 * Generated apps are written for bundlers, and a check runs them in plain Node. This source goes in front of the check
 * driver and teaches Node, for that one process: extensionless and folder imports, a ".js" name for a ".ts" file,
 * tsconfig path aliases, TypeScript and JSX, and imports of styles, images and JSON. Nothing is written into the
 * checkout. The per-task checks put it in front of their driver; the merge gate preloads it for each feature script.
 */
export const CHECK_IMPORT_HOOKS = String.raw`
(function teachWebImports() {
  const nodeModule = require("node:module");
  if (typeof nodeModule.registerHooks !== "function") return;
  // The check's answer is its only output: Node's notice that type stripping is experimental stays out of it.
  process.emitWarning = () => {};
  const fs = require("node:fs");
  const path = require("node:path");
  const url = require("node:url");
  const root = process.cwd();
  let ts = null; try { ts = require("typescript"); } catch {}
  let esbuild = null; try { esbuild = require("esbuild"); } catch {}
  const aliases = [];
  for (const name of ["tsconfig.json", "tsconfig.app.json", "jsconfig.json"]) {
    try {
      const text = fs.readFileSync(path.join(root, name), "utf8")
        .replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (_all, quoted) => quoted || "")
        .replace(/,(\s*[}\]])/g, "$1");
      const options = JSON.parse(text).compilerOptions || {};
      const base = path.resolve(root, options.baseUrl || ".");
      for (const [key, targets] of Object.entries(options.paths || {})) aliases.push({ key, base, targets });
    } catch {}
  }
  const isFile = (file) => { try { return fs.statSync(file).isFile(); } catch { return false; } };
  const endings = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".json"];
  function fileFor(base) {
    if (isFile(base)) return base;
    for (const end of endings) if (isFile(base + end)) return base + end;
    const written = /\.(?:js|jsx|mjs)$/i.exec(base);
    if (written) {
      for (const end of [".ts", ".tsx", ".mts"]) if (isFile(base.slice(0, written.index) + end)) return base.slice(0, written.index) + end;
    }
    for (const end of endings) if (isFile(path.join(base, "index" + end))) return path.join(base, "index" + end);
    return null;
  }
  function candidates(specifier, parent) {
    if (specifier.startsWith("./") || specifier.startsWith("../")) return [path.resolve(path.dirname(parent), specifier)];
    const found = [];
    for (const { key, base, targets } of aliases) {
      const star = key.indexOf("*");
      const before = star < 0 ? key : key.slice(0, star);
      const after = star < 0 ? "" : key.slice(star + 1);
      const matches = star < 0 ? specifier === key : specifier.startsWith(before) && specifier.endsWith(after);
      if (!matches) continue;
      const middle = specifier.slice(before.length, specifier.length - after.length);
      for (const target of targets) found.push(path.resolve(base, String(target).replace("*", middle)));
    }
    return found;
  }
  const ownFile = (address) => typeof address === "string" && address.startsWith("file:") && !address.includes("/node_modules/");
  const asModule = (source) => ({ format: "module", source, shortCircuit: true });
  nodeModule.registerHooks({
    resolve(specifier, context, next) {
      if (ownFile(context.parentURL)) {
        for (const base of candidates(specifier, url.fileURLToPath(context.parentURL))) {
          const file = fileFor(base);
          if (file) return { url: url.pathToFileURL(file).href, shortCircuit: true };
        }
      }
      return next(specifier, context);
    },
    load(address, context, next) {
      if (!ownFile(address)) return next(address, context);
      const file = url.fileURLToPath(address);
      if (/\.(?:css|scss|sass|less)$/i.test(file)) return asModule("export default {};");
      if (/\.(?:svg|png|jpe?g|gif|webp|avif|ico|woff2?|ttf|mp3|mp4)$/i.test(file)) return asModule("export default " + JSON.stringify(file) + ";");
      if (/\.json$/i.test(file) && !(context.importAttributes && context.importAttributes.type) && !(context.conditions || []).includes("require")) {
        return asModule("export default " + fs.readFileSync(file, "utf8") + ";");
      }
      const typed = /\.(tsx|jsx|ts|mts)$/i.exec(file);
      if (!typed) return next(address, context);
      const source = fs.readFileSync(file, "utf8");
      if (ts) {
        return asModule(ts.transpileModule(source, { fileName: file, compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText);
      }
      if (esbuild) {
        const loader = typed[1].toLowerCase() === "mts" ? "ts" : typed[1].toLowerCase();
        return asModule(esbuild.transformSync(source, { loader, format: "esm", jsx: "automatic" }).code);
      }
      if (typeof nodeModule.stripTypeScriptTypes === "function" && !/x$/i.test(file)) {
        return asModule(nodeModule.stripTypeScriptTypes(source, { mode: "transform" }));
      }
      return next(address, context);
    },
  });
})();
`;
