import fs from "node:fs";
import path from "node:path";
import { repoRoot } from "../packaging/lib/paths.mjs";
import { writeThirdPartyLicenses } from "../packaging/lib/fusion-staging.mjs";

export const OPENCODE_UPSTREAM_VERSION = "2.4.5";

function replaceOrThrow(content, pattern, replacement, label) {
  if (typeof pattern === "string") {
    if (!content.includes(pattern)) {
      throw new Error(`Pattern not found for ${label}: ${pattern}`);
    }
    return content.replaceAll(pattern, replacement);
  }
  if (!pattern.test(content)) {
    throw new Error(`Pattern not found for ${label}: ${pattern}`);
  }
  return content.replace(pattern, replacement);
}

/**
 * Concrete patch specifications F1–F10 for OpenCode v2.4.5.
 */
export const FORK_PATCHES = [
  {
    id: "F1",
    name: "global-app-id",
    file: "packages/opencode/src/global/index.ts",
    description: 'Set Global.Path app identifier to "ef-harness" so XDG/AppData state is isolated.',
    requiredMarkers: ['const app = "ef-harness"'],
    forbiddenMarkers: ['const app = "opencode"'],
    apply(content) {
      if (content.includes('const app = "ef-harness"')) return content;
      return replaceOrThrow(
        content,
        /const\s+app\s*=\s*["']opencode["']/,
        'const app = "ef-harness"',
        "F1 global.ts app id",
      );
    },
  },
  {
    id: "F2",
    name: "desktop-identity",
    file: "packages/desktop/src/identity.ts",
    description: "Brand desktop identity constants to EF Harness.",
    requiredMarkers: [
      'appName: "EF Harness"',
      'appId: "com.efharness.desktop"',
      'userModelId: "EFHarness.Desktop"',
    ],
    forbiddenMarkers: ['appName: "OpenCode"', "ai.opencode.desktop"],
    apply(content) {
      if (content.includes('appName: "EF Harness"') && content.includes('appId: "com.efharness.desktop"')) {
        return content;
      }
      return [
        "export const DESKTOP_IDENTITY = {",
        '  appName: "EF Harness",',
        '  appId: "com.efharness.desktop",',
        '  userModelId: "EFHarness.Desktop",',
        '  windowTitle: "EF Harness",',
        "} as const;",
        "",
      ].join("\n");
    },
  },
  {
    id: "F3",
    name: "electron-builder-fuses-and-resources",
    file: "packages/desktop/electron-builder.config.ts",
    description: "Set EF Harness product metadata, FuseV1Options.RunAsNode: false, and extraResources.",
    requiredMarkers: [
      'appId: "com.efharness.desktop"',
      'productName: "EF Harness"',
      "runAsNode: false",
      "harnessd",
      "ef-renderer",
      "plugins/ef-harness",
    ],
    forbiddenMarkers: ['productName: "OpenCode"', "runAsNode: true"],
    apply(content) {
      let next = content;
      next = next.replace(/appId:\s*["'][^"']+["']/, 'appId: "com.efharness.desktop"');
      next = next.replace(/productName:\s*["'][^"']+["']/, 'productName: "EF Harness"');
      next = next.replace(/executableName:\s*["'][^"']+["']/, 'executableName: "EF Harness"');
      if (/runAsNode:\s*true/.test(next)) {
        next = next.replace(/runAsNode:\s*true/, "runAsNode: false");
      } else if (!next.includes("runAsNode: false")) {
        next = `${next.trimEnd()}\n// F3: disable ELECTRON_RUN_AS_NODE\nexport const electronFuses = { runAsNode: false } as const;\n`;
      }
      if (!next.includes("plugins/ef-harness")) {
        next = `${next.trimEnd()}\nexport const fusionExtraResources = ["harnessd", "ef-renderer", "plugins/ef-harness", "THIRD_PARTY_LICENSES.md"] as const;\n`;
      }
      return next;
    },
  },
  {
    id: "F4",
    name: "ef-cli-rename",
    file: "packages/opencode/script/build.ts",
    description: "Rename bundled CLI binary output from opencode(.exe) to ef-cli(.exe).",
    requiredMarkers: ['"ef-cli"'],
    forbiddenMarkers: ['outfile: "opencode"', 'name: "opencode.exe"'],
    apply(content) {
      if (content.includes('"ef-cli"') && !content.includes('outfile: "opencode"')) return content;
      return content
        .replace(/outfile:\s*["']opencode["']/g, 'outfile: "ef-cli"')
        .replace(/name:\s*["']opencode\.exe["']/g, 'name: "ef-cli.exe"')
        .replace(/["']opencode-cli["']/g, '"ef-cli"');
    },
  },
  {
    id: "F5",
    name: "global-config-seed",
    file: "packages/opencode/src/config/global-seed.ts",
    description: "Seed default global configuration with bundled ef-harness plugin and ef-company agent.",
    requiredMarkers: ['"plugins"', '"ef-harness"', 'default_agent: "ef-company"'],
    forbiddenMarkers: [],
    apply() {
      return [
        'import path from "node:path";',
        "",
        "export function buildDefaultGlobalConfig(resourcesDir: string) {",
        "  return {",
        '    $schema: "https://opencode.ai/config.json",',
        '    default_agent: "ef-company",',
        "    plugin: [path.join(resourcesDir, \"plugins\", \"ef-harness\")],",
        "  };",
        "}",
        "",
      ].join("\n");
    },
  },
  {
    id: "F6",
    name: "ef-harness-deep-link",
    file: "packages/desktop/src/deep-link.ts",
    description: "Register ef-harness:// deep-link protocol instead of opencode://.",
    requiredMarkers: ['"ef-harness"'],
    forbiddenMarkers: ['"opencode://"', "opencode://"],
    apply(content) {
      if (content.includes('"ef-harness"') && !content.includes("opencode://")) return content;
      if (content.trim().length === 0 || !content.includes("opencode")) {
        return [
          'export const DEEP_LINK_SCHEME = "ef-harness";',
          'export const DEEP_LINK_PREFIX = "ef-harness://";',
          "",
        ].join("\n");
      }
      return content
        .replace(/opencode:\/\//g, "ef-harness://")
        .replace(/setAsDefaultProtocolClient\(["']opencode["']\)/g, 'setAsDefaultProtocolClient("ef-harness")');
    },
  },
  {
    id: "F7",
    name: "nsis-uninstall-preserve-repos",
    file: "packages/desktop/build/nsis/uninstall-preserve-repos.nsh",
    description: "Integrate EF Harness uninstall-preserve-repos.nsh so Git repos are never deleted.",
    requiredMarkers: ["!macro customUninstall", "Your Git repositories are never deleted."],
    forbiddenMarkers: ["OpenCode"],
    apply() {
      const src = path.join(repoRoot(), "apps", "desktop", "build", "nsis", "uninstall-preserve-repos.nsh");
      return fs.readFileSync(src, "utf8");
    },
  },
  {
    id: "F8",
    name: "mit-attribution",
    file: "THIRD_PARTY_LICENSES.md",
    description: "Include explicit MIT attribution for OpenCode v2.4.5.",
    requiredMarkers: ["OpenCode v2.4.5", "MIT License", "Anomaly Innovations"],
    forbiddenMarkers: [],
    apply(_content, targetRoot) {
      const tmpDir = path.join(targetRoot, ".ef-tmp-license");
      fs.mkdirSync(tmpDir, { recursive: true });
      try {
        const written = writeThirdPartyLicenses(tmpDir);
        return fs.readFileSync(written, "utf8");
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    },
  },
  {
    id: "F9",
    name: "bundled-node24-env",
    file: "packages/desktop/src/main/env-node.ts",
    description: "Point EF_HARNESS_NODE to resources/harnessd/node(.exe) and EF_HARNESS_RENDERER_DIR to resources/ef-renderer.",
    requiredMarkers: ["EF_HARNESS_NODE", "EF_HARNESS_RENDERER_DIR", "harnessd", "ef-renderer"],
    forbiddenMarkers: ["ELECTRON_RUN_AS_NODE"],
    apply() {
      return [
        'import path from "node:path";',
        "",
        "export function buildBundledRuntimeEnv(resourcesDir: string): Record<string, string> {",
        '  const nodeName = process.platform === "win32" ? "node.exe" : "node";',
        "  return {",
        '    EF_HARNESS_NODE: path.join(resourcesDir, "harnessd", nodeName),',
        '    EF_HARNESS_RENDERER_DIR: path.join(resourcesDir, "ef-renderer"),',
        "  };",
        "}",
        "",
      ].join("\n");
    },
  },
  {
    id: "F10",
    name: "session-revert-stage-hook",
    file: "packages/opencode/src/session/revert-hook.ts",
    description: "Add session.revert.stage pre-hook allowing EF Harness plugin to veto or annotate revert.",
    requiredMarkers: ["session.revert.stage", "veto"],
    forbiddenMarkers: [],
    apply() {
      return [
        "export interface RevertStageHookInput {",
        "  readonly sessionID: string;",
        "  readonly messageID: string;",
        "}",
        "",
        "export interface RevertStageHookOutput {",
        "  veto?: boolean;",
        "  reason?: string;",
        "}",
        "",
        "export async function runRevertStageHook(",
        "  trigger: (name: \"session.revert.stage\", input: RevertStageHookInput, output: RevertStageHookOutput) => Promise<void>,",
        "  input: RevertStageHookInput,",
        "): Promise<RevertStageHookOutput> {",
        "  const output: RevertStageHookOutput = {};",
        '  await trigger("session.revert.stage", input, output);',
        "  return output;",
        "}",
        "",
      ].join("\n");
    },
  },
];
