import { brand } from "@opencode/brand"

/** Takes keys, addresses, e-mail addresses and file paths out of a line before it goes into a public report. */
export function redact(text: string) {
  return text
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, "<address>")
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, "<e-mail>")
    .replace(/\b[A-Za-z]:[\\/][^\r\n"'<>|]*/g, "<path>")
    .replace(/(^|[\s"'(=])(?:\/[\w.@ -]+){2,}\/?/g, "$1<path>")
    .replace(/\b(?=[\w-]*\d)[\w-]{20,}\b/g, "<key>")
}

/** A new bug report with only the version, the system and the first line of the error. GitHub shows it before sending. */
export function reportUrl(error: string, version?: string, system?: string) {
  const body = [
    `Version: ${version ?? "unknown"}`,
    `System: ${system ?? "web"}`,
    "",
    redact(error.split("\n")[0]!).slice(0, 300),
    "",
    "What were you doing?",
    "",
  ].join("\n")
  return `${brand.links.bugs}&body=${encodeURIComponent(body)}`
}
