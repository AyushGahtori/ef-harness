// Normalizes CLI and API output so a stock build and a patched build can be compared on what they do, not on
// where they ran, which version string they carry, or when they ran.

/** Every spelling a Windows path can take in output: forward slashes, backslashes, JSON-escaped backslashes. */
export function pathVariants(root) {
  const forward = root.replace(/\\/g, "/").replace(/\/+$/, "")
  const back = forward.replace(/\//g, "\\")
  const jsonBack = back.replace(/\\/g, "\\\\")
  const set = new Set([forward, back, jsonBack])
  // Output may print the drive letter in either case.
  for (const value of [...set]) set.add(value.replace(/^[A-Za-z]:/, (drive) => drive.toLowerCase()))
  for (const value of [...set]) set.add(value.replace(/^[A-Za-z]:/, (drive) => drive.toUpperCase()))
  return [...set]
}

/**
 * @param {string} text
 * @param {{ roots: Array<[string, string]> }} ctx roots are [absolutePath, placeholder], longest paths are replaced first
 */
export function normalize(text, ctx) {
  let out = text.replace(/\r\n/g, "\n").replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "")
  const roots = [...ctx.roots].sort((a, b) => b[0].length - a[0].length)
  for (const [root, placeholder] of roots) {
    for (const variant of pathVariants(root)) out = out.split(variant).join(placeholder)
  }
  out = out
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "<UUID>")
    .replace(/\b(?:ses|msg|prt|prj|proj|per|wrk|evt|tsk|inv|ctx)_[A-Za-z0-9]{6,}\b/g, "<ID>")
    .replace(/\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?/g, "<TS>")
    .replace(/\b1[5-9]\d{11}\b/g, "<TS>")
    .replace(/\b\d+(?:\.\d+)?\s?(?:ms|µs|s)\b/g, "<DUR>")
    .replace(/\bpid[ :=]+\d+/gi, "pid <PID>")
    .replace(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g, "<IP>")
    .replace(/(localhost|<IP>|\[::1\]):\d{2,5}\b/g, "$1:<PORT>")
    .replace(/\bv?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?\b/g, "<VERSION>")
  return out
    .split("\n")
    .map((line) => line.replace(/\s+$/, ""))
    .join("\n")
}

/**
 * Applies a documented token mapping to the patched output: each [patchedText, stockText] pair turns the patched
 * spelling back into the stock one. A row passes as an intended diff only when the mapped patched output equals the
 * stock output, so the mapping can hide exactly the documented change and nothing else.
 */
export function mapPatchedToStock(text, pairs) {
  let out = text
  for (const [patchedText, stockText] of pairs) {
    out = patchedText instanceof RegExp ? out.replace(patchedText, () => stockText) : out.split(patchedText).join(stockText)
  }
  return out
}
