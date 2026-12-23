// Changes the product name in every text of every language, at the places where the app loads its texts. The language
// files stay as OpenCode wrote them, so taking over their updates does not conflict.
import data from "../brand.json" with { type: "json" }

/** Texts about OpenCode's own services (Zen, Go, Console). They are its products, so they keep its name. */
export const KEEP = new Set([
  "command.usage.view.description",
  "dialog.model.unpaid.freeModels.title",
  "provider.connect.opencode.name",
  "provider.connect.opencode.freeName",
  "provider.connect.console.start.title",
  "provider.connect.console.start.description",
  "provider.connect.console.start.signIn",
  "provider.connect.console.serviceKeyDescription",
  "provider.connect.console.key.label",
  "provider.connect.console.connected",
  "provider.connect.console.refreshFailed",
  "provider.connect.console.noModels",
  "settings.extensions.console.replaced",
  "usage.section.go",
  "usage.section.console",
  "usage.go.meter.label",
  "usage.signedOut.title",
  "usage.signedOut.body",
  "ui.sessionTurn.goLimit.title",
  "ui.sessionTurn.goLimit.lineReset",
  "dialog.usageExceeded.freeTier.description",
  // The honest credit line on the About page, and the old-theme name.
  "settings.about.trademark",
])

/** Texts that need a new sentence, not only a new name. English is shown in every language until it is translated. */
export const REWRITE: Record<string, string> = {
  "command.provider.connect.description": "Connect an AI provider",
  // Lower case with grammatical endings in several languages. WSL is hidden for now.
  "error.opencodeMissing": `${data.name} is not installed in this distro`,
  "error.opencodeCannotRun": `${data.name} is installed but could not run`,
  "server.row.incompatible":
    "This server is running version {{version}} of EF Harness, which isn't compatible with this app. Update the server to continue.",
  "session.error.incompatible.description":
    "{{server}} is running version {{version}} of EF Harness, which isn't compatible with this app. Update the server to continue.",
  "error.page.report.prefix": `You can send this error to the ${data.name} team`,
  "error.page.report.discord": "on GitHub",
  "error.chain.checkConfig": "Check your EF settings file: the provider and model names",
  "settings.extensions.manageConfig": "Manage in your EF settings file",
  "settings.about.description": data.description,
  "settings.about.website": data.links.home.replace("https://", ""),
  "settings.about.trademark": "Built with open source software, including OpenCode.",
}

export function renameText(text: string) {
  return text
    // Translations still name the old command; the English text already says ef.
    .replace(/\bopencode2\b/g, data.command)
    .replace(/\bopencode\.jsonc?\b/g, "your EF settings file")
    .replace(/\bopencode (pair|service|upgrade)\b/g, `${data.command} $1`)
    .replace(/OpenCode V2/g, data.name)
    .replace(/OpenCode/g, data.name)
    // Some translations write it in lower case. A file name, address or identifier that contains it is left alone.
    .replace(/(?<![\w./@-])[Oo]pencode(?![\w/-]|\.\w)/g, data.name)
}

export function rename(key: string, text: string) {
  const rewritten = REWRITE[key]
  if (rewritten !== undefined) return rewritten
  return KEEP.has(key) ? text : renameText(text)
}

/** A copy of a message dictionary with the brand applied. A value that is not a string is kept as it is. */
export function renameDictionary<T extends Readonly<Record<string, unknown>>>(dictionary: T): T {
  // SAFETY: the keys are unchanged and every string stays a string.
  return Object.fromEntries(
    Object.entries(dictionary).map(([key, value]) => [key, typeof value === "string" ? rename(key, value) : value]),
  ) as T
}
