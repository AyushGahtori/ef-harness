# OpenCode v2.4.5 Fork Patch Kit (`F1`–`F10`)

This directory documents the bounded patch set (`F1`–`F10`) applied to the upstream **OpenCode v2.4.5** repository (`AyushGahtori/ef-harness-app`) to produce the fused **EF Harness** desktop application.

- **Upstream pin:** OpenCode `v2.4.5`
- **Executable / Brand:** `EF Harness` (`com.efharness.desktop`, `EFHarness.Desktop`)
- **Deep link scheme:** `ef-harness://`
- **Bundled CLI:** `ef-cli` / `ef-cli.exe`
- **Machine-readable specs & tooling:** [`scripts/opencode-fork/patches.mjs`](../../scripts/opencode-fork/patches.mjs), [`apply-patches.mjs`](../../scripts/opencode-fork/apply-patches.mjs), [`verify-patches.mjs`](../../scripts/opencode-fork/verify-patches.mjs)

## Patch Budget (`F1`–`F10`)

| ID | Target in OpenCode v2.4.5 | Purpose |
| --- | --- | --- |
| `F1` | `packages/opencode/src/global/index.ts` | Set `app = "ef-harness"` so XDG/AppData state is isolated from stock OpenCode. |
| `F2` | `packages/desktop/src/identity.ts` | Brand desktop identity (`appName: "EF Harness"`, `appId: "com.efharness.desktop"`, `userModelId: "EFHarness.Desktop"`). |
| `F3` | `packages/desktop/electron-builder.config.ts` | Set `productName: "EF Harness"`, `executableName: "EF Harness"`, `electronFuses` with `runAsNode: false`, and `extraResources` for `harnessd/`, `ef-renderer/`, `plugins/ef-harness/`, and `THIRD_PARTY_LICENSES.md`. |
| `F4` | `packages/opencode/script/build.ts`, `packages/desktop/electron-builder.config.ts` | Rename bundled CLI binary from `opencode(.exe)` to `ef-cli(.exe)`. |
| `F5` | `packages/opencode/src/config/global-seed.ts` | Seed default global config with `resources/plugins/ef-harness` and default agent `ef-company`. |
| `F6` | `packages/desktop/src/deep-link.ts`, `packages/desktop/electron-builder.config.ts` | Register `ef-harness://` deep-link protocol (replacing `opencode://`). |
| `F7` | `packages/desktop/build/nsis/uninstall-preserve-repos.nsh`, `electron-builder.config.ts` | Integrate `uninstall-preserve-repos.nsh` (`!macro customUninstall`) so user Git repos are never deleted and cache removal is opt-in. |
| `F8` | `THIRD_PARTY_LICENSES.md`, `packages/desktop/src/about.ts` | Include explicit MIT attribution notice for OpenCode v2.4.5 and surface it in About. |
| `F9` | `packages/desktop/src/main/env-node.ts` | Set `EF_HARNESS_NODE` to `resources/harnessd/node(.exe)` and `EF_HARNESS_RENDERER_DIR` to `resources/ef-renderer` (required because `F3` disables `ELECTRON_RUN_AS_NODE`). |
| `F10` | `packages/opencode/src/session/revert-hook.ts` | Add `session.revert.stage` pre-hook so the EF Harness plugin can veto/annotate revert before staging. |

## Usage

1. Stage EF Harness fusion resources:
   ```powershell
   node scripts/packaging/stage-fusion-bundle.mjs --output <path-to-fork>/resources
   ```
2. Apply patches to a clean OpenCode v2.4.5 checkout:
   ```powershell
   node scripts/opencode-fork/apply-patches.mjs --target <path-to-fork>
   ```
3. Verify all `F1`–`F10` invariants and run the CI branding scan:
   ```powershell
   node scripts/opencode-fork/verify-patches.mjs --target <path-to-fork>
   ```
4. Self-check the patch kit without a local fork clone:
   ```powershell
   node scripts/opencode-fork/verify-patches.mjs --self-check
   ```
