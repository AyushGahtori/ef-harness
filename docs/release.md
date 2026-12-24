# Releasing EF Harness

## Before the first release (once)

- [ ] `opencode/` is on the release branch: run `node scripts/packaging/sync-app.mjs --app <path of the app clone>`,
      review and commit. The release workflow cannot build without it.
- [x] `scripts/packaging/release-tools.json` holds the SHA-256 of each shipped tool. When you change a version, take the
      SHA-256 the publisher states for that exact file (Git for Windows: the release page on GitHub. Node.js:
      `SHASUMS256.txt` beside the download. pnpm: the npm registry publishes SHA-1 and SHA-512 only, so download the
      file, check it against the published SHA-512, then take its SHA-256).
- [ ] Licence texts: a release fails while a shipped package has none. The build prints the names. Add each text,
      copied from the package's own repository, as `scripts/packaging/license-texts/<name>.txt` (`/` written as `__`).
      Owner to review: these seven declare a licence but ship no licence file, and none was found for that licence in
      their other published versions or repositories, so their file is the standard SPDX text (the first line says so):
      `@npmcli/agent` 4.0.2 (ISC), `@solidjs/meta` 0.29.4 (MIT), `brotli` 1.3.3 (MIT), `dfa` 1.2.0 (MIT),
      `lazy-val` 1.0.5 (MIT), `spdx-exceptions` 2.5.0 (CC-BY-3.0), `spdx-license-ids` 3.0.23 (CC0-1.0).
      Holder names come from each `package.json`; no year is stated. The first line of each file names a version, so
      check the file again when that package is updated.
      The bundled pnpm ships no licence files for its own dependencies. Ten that no other shipped folder covers have a
      file there too: eight copied from the package's `LICENSE.md`, and `eastasianwidth` 0.2.0 and `err-code` 2.0.3
      (both MIT, no licence file) as the standard SPDX text, for the owner to review like the seven above.
- [x] Licence for EF Harness: MIT (below).
- [ ] Finish and publish the privacy notice ([privacy.md](privacy.md)) and terms of use
      ([terms.md](terms.md)).
- [ ] Code signing: the workflow builds an unsigned installer. Signing needs a certificate or signing service and more
      wiring than a secret (`scripts/packaging/lib/signing.mjs` signs only with a certificate thumbprint).

## Every release

1. All tests and release checks pass on the commit to be released.
2. Set `version` in `package.json` (higher than every earlier one), commit, tag `v<version>`, push the tag.
3. The workflow builds the installer, checks the installed service and the shipped tools, and publishes a
   **pre-release**. Installed apps do not take pre-releases.
4. Try the installer on a clean Windows 10 and Windows 11 PC or VM with no developer tools:
   - [ ] installs as a standard user, including a user name with a space and a non-Latin letter
   - [ ] starts, with antivirus on
   - [ ] a key or sign-in is saved and one message is answered
   - [ ] a small new project reaches Preview
   - [ ] Help > Third-party licenses opens and lists the shipped packages
   - [ ] an installed earlier version updates to this one and keeps its projects
   - [ ] uninstall leaves projects in place
5. Promote it: on GitHub, edit the release, clear "Set as a pre-release" and set it as latest.

## Rolling back

- Not promoted yet: delete the pre-release. No user has it.
- Already promoted: make the earlier release "latest" again so new downloads get it. Apps that already updated will not
  go back by themselves: release the last good code with a higher version number. A newer version may have upgraded a
  project database that older code refuses to open, so check that before releasing the old code.

## Licence

EF Harness is under the MIT licence ([LICENSE](../LICENSE)). What others wrote keeps its own licence:

- OpenCode is MIT: keep its notice.
- Git (GPL-2.0) is shipped as a separate program: ship its licence and offer its source (a link to the exact Git for
  Windows release is the usual way; confirm that this satisfies you).
- libvips, inside `sharp`, is LGPL: ship the LGPL text and leave its DLL replaceable. The package's own licence file may
  not contain that text, so check the generated notices.
- Node.js, pnpm and the other libraries are mostly permissive and listed in the generated notices.
