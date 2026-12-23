# Broken-apps measurement

How well do EF's checks catch a broken app, and how often do they call a working app broken?
Six small working apps, broken copies of them and harmless changes of them are each sent through the
check pipeline (`runner.ts`). No paid model is used.

## How to repeat this measurement (before every release)

From the repository root, one group at a time (the runs start real apps and a real browser):

```bash
npx tsc -b
EF_BENCH_FILTER=base     EF_BENCH_OUT="$PWD/test-results/bench-base.json"     npx vitest run benchmarks/broken-apps --project system --maxWorkers=1
BASE="$PWD/test-results/bench-base.json"
for group in harmless dev held_back new; do
  EF_BENCH_FILTER=$group EF_BENCH_BASE_JSON="$BASE" EF_BENCH_OUT="$PWD/test-results/bench-$group.json" \
    npx vitest run benchmarks/broken-apps --project system --maxWorkers=1
done
```

Run `base` first: the other groups subtract what the unbroken app already shows, so that only findings caused by the
fault count ("fault-specific").

| Variable | Meaning |
| --- | --- |
| `EF_BENCH_FILTER` | `base`, `harmless`, `dev`, `held_back`, `new`, `outcome` or `all`; commas join them |
| `EF_BENCH_IDS` | comma-separated case ids, to rerun a few |
| `EF_BENCH_JOURNEYS` | `planned` uses `planned-journeys.ts`: what the planner is now asked to write, not measured with a model |
| `EF_BENCH_OUT` | where the result file goes |
| `EF_BENCH_BASE_JSON` | the result file of the `base` run |
| `EF_BENCH_REVEAL_HELD_BACK` | `1` puts the held-back cases into the result file |

## Reading the result

- `base` and `harmless` are working apps: every catch there is a false alarm. The target is 0.
- `dev`, `held_back` and `new_broken` are broken: the target is at least 90% fault-specific catches.
- `dev` and `held_back` have been looked at while the checks were improved, so they no longer show how the checks do
  on something unseen. Before changing a check again, add new broken and new working cases, measure them once, and
  only then tune.
- The planner is not measured: each app carries a written plan. A check the planner would never write is not tested.
- `outcome` is the "it works, but wrongly" group (`variants-outcome.ts`): 12 broken apps and 6 correct ones.
- With `EF_BENCH_JOURNEYS=planned` the journeys were written by hand from fixed templates, one per kind of behaviour.
  They show what the checks catch when the planner writes such journeys, not that a model does.
