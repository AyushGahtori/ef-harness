# Test migration tooling

Companion to `docs/plans/TEST-SPEED-PLAN.md` section 7. Nothing here runs an old test. Every script reads source
text only. Run all commands from the repo root: `C:\Users\Ayush\Desktop\ef harness\ef-harness`.

## Files

| File | Purpose |
|---|---|
| `inventory.csv` | One row per existing test file (plan 7.1). Regenerate with the command below. |
| `ledger/<AREA-ID>.md` | One row per old `it`/`test` title (plan 7.2). Fill the status column. |
| `scripts/test-kit/codemods/*.mjs` | Mechanical rewrites (plan 7.3). Dry run by default. |

## Commands

```
node scripts/test-kit/inventory.mjs                       # rebuild inventory.csv (static, a few seconds)
node scripts/test-kit/inventory.mjs --logs <dir>          # look for old vitest logs in another folder

node scripts/test-kit/ledger.mjs init                     # create missing ledger files (never overwrites)
node scripts/test-kit/ledger.mjs init --force             # overwrite every ledger file (destroys filled rows)
node scripts/test-kit/ledger.mjs check                    # exit 1 on an empty, invalid or missing ledger row

node scripts/test-kit/coverage-map.mjs                    # per-area behaviour counts vs plan section 5; exit 1 if short

node scripts/test-kit/lint-tests.mjs                      # report-only: every rule R1-R7, whole repo
node scripts/test-kit/lint-tests.mjs --changed-only       # only test files that differ from HEAD (plus untracked)
node scripts/test-kit/lint-tests.mjs --strict             # exit 1 on any violation

node --test scripts/test-kit/*.test.mjs                   # the tooling self-tests (about half a second)
```

## Codemods

Each codemod takes `--paths <glob>` (repeatable, or comma-separated; matched against repo paths) and `--diff`
(print the changed lines). Without `--apply` it changes nothing. A file that has any flag is never written. Flagged
files go to the manual list in the output.

```
node scripts/test-kit/codemods/rename-tier.mjs --paths "tests/e2e/review-trials/**"          # dry run
node scripts/test-kit/codemods/rename-tier.mjs --paths "tests/e2e/review-trials/**" --apply  # rename MOVE-RELEASE and REWRITE-SYSTEM files

node scripts/test-kit/codemods/replace-startDaemon.mjs --paths "apps/daemon/tests/durable/**" --diff
node scripts/test-kit/codemods/replace-sleeps.mjs --paths "packages/db/tests/**" --diff
node scripts/test-kit/codemods/unique-paths.mjs --paths "packages/ipc/tests/**" --diff
```

`rename-tier` renames files only (`fs.rename`, no git). It reads the `proposed_label` column, so regenerate the
inventory first if labels change. Add `--apply` only when your lane owns those files.

Each codemod is the mechanical part of a lane's job. After `--apply`, the agent still does the manual items in the
output: the flagged files, a mutation check (plan 4.1 rule 9) and the ledger rows.

## Rules for lanes

- Run `ledger.mjs check` and `coverage-map.mjs` for your areas before you report DONE.
- Never `init --force` a ledger you have partly filled.
- Ledger status values: `MIGRATED`, `MERGED`, `MOVED-RELEASE`, `REPLACED-BY-SMOKE (step N)`, `DROPPED: <reason>`.
  MIGRATED and MERGED need `new file::test` naming a test that exists.
- Do not delete an old file until all its ledger rows are filled.
- Lint rules R1-R7 are listed in `scripts/test-kit/lint-tests.mjs` (`RULES`). Report-only until lane 8.
