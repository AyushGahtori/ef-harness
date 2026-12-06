# Replay cassettes

`replay-baseline.json` is the committed baseline of `scripts/replay-report.mjs` (tokens, simulated cache hits, rubric).

The offline replay (`apps/daemon/tests/replay/swipematch-replay.test.ts`) records answers in memory and replays them,
so it needs no network. Cassettes recorded from a real model are added here by a human; agents never record.
A request with no recording is listed under `missing` in the report and fails the replay lane.
