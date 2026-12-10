// Pure helpers for the conformance runner, kept free of process and file access so they can be unit tested
// (conformance.test.mjs). run.mjs and cases.mjs import them.

/**
 * Subcommand names from a `--help` page: the lines under the SUBCOMMANDS heading, up to the first blank line. An alias
 * listed as "upgrade, update" yields both names. Returns [] when the page has no SUBCOMMANDS section.
 */
export function subcommandsOf(helpText) {
  const lines = helpText.split("\n")
  const start = lines.findIndex((line) => line.trim() === "SUBCOMMANDS")
  if (start < 0) return []
  const names = []
  for (let i = start + 1; i < lines.length; i += 1) {
    if (lines[i].trim() === "") break
    const match = /^ {2}([a-z][a-z0-9-]*)(?:, ([a-z][a-z0-9-]*))?\s/.exec(lines[i])
    if (match) names.push(match[1], ...(match[2] ? [match[2]] : []))
  }
  return names
}

/**
 * JSON pointers (RFC 6901 escaping) at which two values differ. A key present on one side only is reported with
 * "(patched only)" or "(stock only)" appended, so an allowlist prefix still matches it. A type or array/object
 * mismatch reports the pointer of the mismatched value.
 */
export function diffPointers(a, b, base = "") {
  if (Object.is(a, b)) return []
  const bothObjects = typeof a === "object" && typeof b === "object" && a !== null && b !== null
  if (!bothObjects || Array.isArray(a) !== Array.isArray(b)) return [base || "/"]
  const out = []
  for (const key of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) {
    const pointer = `${base}/${String(key).replace(/~/g, "~0").replace(/\//g, "~1")}`
    if (!(key in a)) out.push(`${pointer} (patched only)`)
    else if (!(key in b)) out.push(`${pointer} (stock only)`)
    else out.push(...diffPointers(a[key], b[key], pointer))
  }
  return out
}

const HTTP_METHODS = ["get", "post", "put", "patch", "delete", "options", "head"]

/** Sorted "METHOD /path operationId" lines for every HTTP operation of an OpenAPI document. */
export function routesOf(doc) {
  return Object.entries(doc.paths ?? {})
    .flatMap(([route, item]) =>
      Object.entries(item)
        .filter(([method]) => HTTP_METHODS.includes(method))
        .map(([method, op]) => `${method.toUpperCase()} ${route} ${op.operationId ?? "-"}`),
    )
    .sort()
}
