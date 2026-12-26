# Working on EF Harness

You need Node.js 24, Git and pnpm (the version stands in `package.json`).

```bash
pnpm install --frozen-lockfile
```

```bash
pnpm build
```

```bash
pnpm test:fast
```

- `pnpm test:system` runs the slower tests with real files, processes and databases. `pnpm gate:release` runs the slowest ones.
- Some tests run only on Windows. GitHub Actions runs them (`.github/workflows/windows-proof.yml`). A skipped test is not a passed test.
- A fix comes with a test that fails without it.
- A changed prompt needs a higher version, and its hash is written again: run the `prompt-hashes` tests with `EF_UPDATE_PROMPT_HASHES=1`.
- Texts for users are short, plain English.
- This repository is public: no keys, names, e-mail addresses, recorded AI requests or paths from your computer.

Start reading at [architecture.md](architecture.md). [CONTRIBUTING_AGENTS.md](CONTRIBUTING_AGENTS.md) holds the older rules for AI workers on the numbered tasks.
