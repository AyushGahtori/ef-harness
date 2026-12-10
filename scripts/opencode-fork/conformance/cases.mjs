import { routesOf } from "./helpers.mjs"

// The v2.4.5 conformance table. Each row runs against the stock build and the patched build with the same inputs.
//
// A row is one of
//   kind "same":     the normalized output and the exit code are identical on both builds, or
//   kind "intended": the normalized outputs differ, and the patched output maps back to the stock output through the
//                    documented tokens of the F-patch named in `tokens` (BRANDING_TOKENS below). A row whose outputs do
//                    not differ is a failure: the documented patch is not doing anything.
// A row may add a custom `check`, which must also hold. `check({ stock, patched, pair })` returns a list of failure
// messages. Each side carries `code`, `text` (normalized), `captured` (files read after the run), and for server rows
// `ready`, `exit`, `freed`, `openapi`. `pair` carries `differingPointers` for OpenAPI rows.
//
// Auto-discovered `--help` rows (one per command and nested subcommand, read from the stock binary) are classified
// the same way at run time; see run.mjs.

/**
 * Every documented textual difference the patches introduce, in the order they are applied to the patched output.
 * `patched` and `stock` are the strings on each side; a RegExp `patched` is matched with its own flags.
 */
export const BRANDING_TOKENS = {
  F1: [{ patched: "ef-harness", stock: "opencode" }],
  F4: [
    { patched: /\bef-cli\b/g, stock: "opencode" },
    { patched: /\bef\b/g, stock: "opencode" },
  ],
  F12: [{ patched: "EF Harness", stock: "OpenCode" }],
}

/**
 * Server API differences the F-patches allow. Each prefix is a JSON pointer into the OpenAPI document; any differing
 * pointer outside these prefixes fails the API row.
 */
export const API_DIFF_ALLOWLIST = [
  // F10 adds the revert.stage hook. A plugin veto fails the stage with Session.RevertVetoedError, which joins the
  // error union of the stage route's 409 response (the schema reference, its anyOf, and the response description).
  {
    prefix: "/paths/~1api~1session~1{sessionID}~1revert~1stage/post/responses/409",
    patch: "F10",
    note: "F10 revert.stage veto error in the 409 response",
  },
  // F10 also adds the veto error's own component schema (RevertVetoedError and its Encoded form).
  { prefix: "/components/schemas/RevertVetoedError", patch: "F10", note: "F10 typed veto error schema" },
]

/**
 * F5 seeds <config>/ef-harness/opencode.json on first run, and `debug config` lists that file as a document source.
 * The stock build has no such source. This transform removes exactly that first entry from the patched output (the
 * row's check confirms the entry was there), so the rest of the output is compared with the stock output.
 */
export function removeSeededDocument(text) {
  return text.replace(/  \{\n    "type": "document",[\s\S]*?\n  \},?\n/, "")
}


/**
 * Builds the explicit rows. `fx` supplies fixture paths and the project-config writer from run.mjs.
 */
export function explicitRows(fx) {
  const exec = (argv, extra = {}) => ({ type: "exec", argv, ...extra })
  return [
    // ---- exit codes and version ---------------------------------------------------------------------------
    {
      id: "exit.version",
      group: "exit codes",
      title: "--version prints the command name and version",
      kind: "intended",
      tokens: ["F4"],
      run: exec(["--version"]),
      check: ({ patched }) =>
        // Read the raw output: the normalized text masks the version number.
        patched.raw.split("\n")[0].startsWith("ef v") ? [] : ["patched version line does not name the EF command 'ef'"],
    },
    {
      id: "help.root-usage",
      group: "--help",
      title: "root USAGE names the EF command 'ef', not 'opencode'",
      kind: "intended",
      tokens: ["F4", "F12"],
      run: exec(["--help"]),
      check: ({ patched }) =>
        /^USAGE\n {2}ef <subcommand>/m.test(patched.text) ? [] : ["patched USAGE line does not name the command 'ef'"],
    },
    {
      id: "exit.unknown-command",
      group: "exit codes",
      title: "unknown subcommand exits non-zero with the same message apart from F12 branding",
      kind: "intended",
      tokens: ["F12", "F4"],
      run: exec(["definitely-not-a-command"]),
    },
    {
      id: "exit.unknown-flag",
      group: "exit codes",
      title: "unknown flag exits non-zero with the same message apart from F12 branding",
      kind: "intended",
      tokens: ["F12", "F4"],
      run: exec(["--definitely-not-a-flag"]),
    },
    {
      id: "exit.api-missing-operation",
      group: "exit codes",
      title: "api without an operation exits non-zero with the same message apart from the EF command name",
      kind: "intended",
      tokens: ["F4"],
      run: exec(["api"]),
    },
    {
      id: "exit.service-status-idle",
      group: "exit codes",
      title: "service status with no running service",
      kind: "same",
      run: exec(["service", "status"]),
    },

    // ---- config paths (F1) and first-run config seed (F5) -------------------------------------------------
    {
      id: "paths.debug-paths",
      group: "config paths",
      title: "debug paths reports the data, config, cache and state roots",
      kind: "intended",
      tokens: ["F1"],
      run: exec(["debug", "paths"]),
    },
    {
      id: "paths.debug-config-seed",
      group: "config paths",
      title: "first run with a built EF plugin seeds opencode.json in the EF config root, and only there",
      kind: "intended",
      tokens: ["F1", "F5"],
      // F5 seeds only when EF_HARNESS_PLUGIN_DIR names a built plugin (planner decision: never a $schema-only file).
      env: { EF_HARNESS_PLUGIN_DIR: () => fx.builtPluginDir },
      transformPatched: removeSeededDocument,
      run: exec(["debug", "config"]),
      check: ({ stock, patched }) => {
        const failures = []
        if (stock.captured.globalConfig) failures.push("stock build wrote a global config (baseline changed)")
        if (!patched.text.includes('"type": "document"')) failures.push("patched debug config lists no seeded document source")
        const ef = patched.captured.globalConfig
        if (!ef) failures.push("patched build did not seed <config>/ef-harness/opencode.json")
        else {
          if (!ef.includes('"$schema"')) failures.push("seeded opencode.json has no $schema")
          if (!ef.includes('"default_agent": "ef-company"')) failures.push("seeded opencode.json lacks default_agent ef-company")
          if (!ef.includes(JSON.stringify(fx.builtPluginDir))) failures.push("seeded opencode.json lacks the built plugin path in plugin[]")
        }
        return failures
      },
    },
    {
      id: "paths.debug-config-no-seed-unset",
      group: "config paths",
      title: "without EF_HARNESS_PLUGIN_DIR no opencode.json is seeded in either build",
      kind: "intended",
      tokens: ["F1"],
      // cleanEnv strips every EF_HARNESS* variable from the isolation, so the plugin directory is unset here.
      run: exec(["debug", "config"]),
      check: ({ stock, patched }) => {
        const failures = []
        if (stock.captured.globalConfig) failures.push("stock build wrote a global config (baseline changed)")
        if (patched.captured.globalConfig) failures.push("patched build seeded opencode.json with no built plugin")
        return failures
      },
    },

    // ---- plugin loading path (F5, F9) ---------------------------------------------------------------------
    {
      id: "plugin.list-explicit-plugin",
      group: "plugin loading",
      title: "plugin list with a built plugin directory in the project config",
      kind: "same",
      setup: (iso) => fx.writeProjectConfig(iso, { plugin: [fx.builtPluginDir] }),
      run: exec(["plugin", "list"]),
    },
    {
      id: "plugin.missing-path-skipped",
      group: "plugin loading",
      // Both builds exit 0 with identical output here. The F5 warning ("configured plugin path does not exist; skipping")
      // is logged only when a plugin is loaded, and this command does not load plugins; it is recorded as a gap.
      title: "plugin list with a configured plugin path that does not exist (both builds exit 0; F5 warning not observable here)",
      kind: "same",
      setup: (iso) => fx.writeProjectConfig(iso, { plugin: [fx.missingPluginDir] }),
      run: exec(["plugin", "list"]),
    },
    {
      id: "plugin.seed-built-ef-plugin",
      group: "plugin loading",
      title: "a built EF plugin (EF_HARNESS_PLUGIN_DIR) is seeded into the global config",
      kind: "intended",
      tokens: ["F1", "F5"],
      env: { EF_HARNESS_PLUGIN_DIR: () => fx.builtPluginDir },
      transformPatched: removeSeededDocument,
      run: exec(["debug", "config"]),
      check: ({ stock, patched }) => {
        const failures = []
        if (stock.captured.globalConfig) failures.push("stock build wrote a global config (baseline changed)")
        if (!patched.text.includes('"type": "document"')) failures.push("patched debug config lists no seeded document source")
        const ef = patched.captured.globalConfig ?? ""
        if (!ef.includes('"default_agent": "ef-company"')) failures.push("seed lacks default_agent ef-company")
        if (!ef.includes(JSON.stringify(fx.builtPluginDir))) failures.push("seed lacks the built plugin path in plugin[]")
        return failures
      },
    },

    // ---- service startup and API routes -------------------------------------------------------------------
    {
      id: "serve.startup-probe-stop",
      group: "service startup",
      title: "serve --port starts, answers HTTP, and stops on SIGTERM with the port released",
      kind: "same",
      run: { type: "serve" },
      check: ({ stock, patched }) =>
        [stock, patched].flatMap((side) => {
          const failures = []
          if (!side.ready) failures.push(`${side.label} server never answered /openapi.json`)
          if (side.exit.timedOut) failures.push(`${side.label} server did not exit within 20 s of SIGTERM`)
          if (!side.freed) failures.push(`${side.label} port is still bound after exit`)
          return failures
        }),
    },
    {
      id: "api.route-set-and-schema",
      group: "service startup",
      title: "OpenAPI route set is identical; schema differences are only the allowlisted F10 pointers",
      kind: "same",
      run: { type: "serve" },
      check: ({ stock, patched, pair }) => {
        const failures = []
        if (!stock.openapi || !patched.openapi) return ["OpenAPI document missing from one side"]
        const a = routesOf(stock.openapi)
        const b = routesOf(patched.openapi)
        if (a.length === 0) failures.push("stock OpenAPI has no routes")
        const onlyStock = a.filter((r) => !b.includes(r))
        const onlyPatched = b.filter((r) => !a.includes(r))
        if (onlyStock.length || onlyPatched.length) {
          failures.push(
            `route set differs: ${onlyStock.length} only in stock, ${onlyPatched.length} only in patched ` +
              `(${[...onlyStock, ...onlyPatched].slice(0, 4).join("; ")})`,
          )
        }
        for (const pointer of pair.differingPointers) {
          if (!API_DIFF_ALLOWLIST.some((entry) => pointer.startsWith(entry.prefix))) {
            failures.push(`unallowlisted schema difference at ${pointer}`)
          }
        }
        pair.routeCount = a.length
        pair.allowlistedPointers = pair.differingPointers.length
        return failures
      },
    },
    {
      id: "api.standalone-health",
      group: "service startup",
      title: "api --standalone GET /global/health answers the same",
      kind: "same",
      run: exec(["api", "--standalone", "GET", "/global/health"]),
    },

    // ---- managed background service (F1, F13) -------------------------------------------------------------
    {
      id: "service.managed-port",
      group: "service startup",
      // Both managed services are started at the same time (run.mjs concurrentServiceRun), so the ports must differ for
      // both to start, and each must answer with its own credentials while the other one runs.
      title: "stock and EF managed services start together on different ports and both answer",
      kind: "same",
      run: { type: "concurrent-service", argv: ["service", "start"] },
      check: ({ stock, patched }) => {
        const failures = []
        const s = stock.captured.managedPort
        const p = patched.captured.managedPort
        if (!s || !p) failures.push("managed service port was not recorded (service start did not write service.json)")
        else if (s === p) failures.push(`stock and EF managed services share port ${s}; they cannot run together`)
        for (const side of [stock, patched]) {
          if (!side.captured.reachable) failures.push(`${side.label} managed service did not answer /openapi.json with its own password`)
        }
        if (!stock.captured.answeredTogether) failures.push("the two managed services did not both answer while running together")
        return failures
      },
    },
  ]
}
