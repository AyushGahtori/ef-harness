# 05 — Build the final Windows installer

Read `00-START-HERE.md` first. **Start ONLY after task 04 reports DONE** (so the installer contains every fix).
Work in `C:\Users\Ayush\Desktop\ef harness\ef-harness`, branch `main`, NO commits.

## Background

`scripts/packaging/build-win-installer.ts` builds `EF-Harness-Setup.exe` (NSIS, electron-builder) from the fork
app + our daemon + plugin + `ef-cli.exe`. It is **unsigned** on purpose (owner has no certificate yet).
winCodeSign tool download was already approved and is already cached — do not download anything else.

## ALREADY DONE (do NOT redo)

1. Staging fixes and audits: `scripts/packaging/lib/{fusion-staging,asar-audit,nsis-fusion}.mjs`,
   `verify-win-install.ps1`, `verify-upstream-sync.mjs`.
2. Update feed + winget manifest generators: `generate-update-feed.mjs`, `generate-winget-manifest.mjs` (local only).
3. Branding in code: author "EF Harness" (gives VersionInfo CompanyName + NSIS publisher),
   copyright "Copyright © 2026 EF Harness", artifact name `EF-Harness-Setup.exe` (build-win-installer.ts ~line 257).
4. Fork patches **F20** (updater parks while a build is active) and **F21** (daemon writes build-activity file;
   update stays parked at quit) in `scripts/opencode-fork/patches.mjs`.
5. NOT VERIFIED when stopped: the final build with everything, the audits on it, VersionInfo/icon check, and the
   local auto-update e2e (feed on localhost via `EF_E2E_FEED_URL`).

## LEFT TO DO

A. Make sure the fork has all patches applied: kit self-check + `verify-patches` ok (22 patches).
B. Build the installer ONCE from the current tree (run in background, log to a file). Use the final ef-cli binary
   from task 01's report (default `C:\efc\staging\resources\ef-cli.exe`).
C. Run on the built installer: the 4 audits (fusion staging, asar audit, nsis fusion, upstream sync) and
   `verify-win-install.ps1` (install → check files → uninstall, per-user, no admin). All must pass.
D. Check branding on the installed `EF Harness.exe`: `(Get-Item <exe>).VersionInfo` → CompanyName "EF Harness",
   LegalCopyright contains "EF Harness", ProductName "EF Harness". The icon is EF's (not OpenCode's). User-facing
   installer text says "EF Harness", not "OpenCode".
E. Local auto-update e2e: build v N and v N+1 with `EF_E2E_FEED_URL=http://127.0.0.1:<port>/`, serve the feed locally
   (a tiny node http server in a scratch folder), install N, confirm it finds N+1. Then with a build "active"
   (write the build-activity file F21 reads), confirm the update PARKS and does not install. If this takes >1 build
   cycle extra and fails twice, report BLOCKED on E only.
F. Report: installer path + `Get-FileHash -Algorithm SHA256` value.
G. Uninstall anything you installed; delete scratch feeds. Do NOT touch: pid 12744,
   `%USERPROFILE%\.local\state\ef-harness\service-ef-main.json`, or the owner's PATH (owner cleans those).

## Files you may edit

- `scripts/packaging/**`
- `scripts/opencode-fork/patches.mjs` (F20/F21 entries only) + kit tests
- the desktop/updater build-activity reader/writer only if F21 is broken (say which file)

## PASS CRITERIA

1. Kit: 22 patches ok, verify-patches ok.
2. Installer build exit 0; path + SHA256 reported.
3. All 4 audits PASS; `verify-win-install.ps1` PASS (install + uninstall clean).
4. VersionInfo: CompanyName = EF Harness, ProductName = EF Harness, copyright EF Harness; no "OpenCode" in
   user-facing installer strings.
5. Auto-update e2e: finds the newer version, AND parks while a build is active (or BLOCKED on E with details).
6. Nothing published, nothing signed, nothing left installed or running.
