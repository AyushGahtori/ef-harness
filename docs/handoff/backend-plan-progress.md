# EF backend plan: progress on `feat/backend-plan`

Worktree: `C:\Users\Ayush\Desktop\ef-wt\backend-plan`. Base: `1a97ea83`. Untouched copy for comparison: `..\backend-base`.
Plan: `C:\Users\Ayush\Desktop\ef harness\EF_BACKEND_PLAN.md`. Never push. Never touch the owner's folders or projects.

## Done
| Items | Commit | Notes |
|---|---|---|
| N1-N4 | 7c16706c | The reply fixture is synthetic, not the real draft of that night |
| N5-N7 | 6399272d | No end-to-end test yet for rewritePlanFiles, keep_answer, the feature-loss guard |
| N8-N10 | see `git log` | "A model answers" is checked without a paid call. Internet question is still a text refusal, not two buttons |

## Next
N11, then tests for L1-L7, S1, P7, then S2-S9, P1-P9, B5-B9, D2, D3, M1a, M3, M7, T65, E18, bug gate,
then M1b, M2, M4-M6, M8, the 50 situations, section 20 (coordinate the renderer with the EF Center session).

## Still open inside done items
- N8: check EF Center shows `build.failed` (screen check).
- N10: two buttons for the internet question (screen part, section 20).

## Test facts
- Run: `EF_TEST_BUDGET=warn node node_modules/vitest/vitest.mjs run <paths> --maxWorkers=2`
- Untouched copy, fast + system: 75 tests failed in 42 files before any change.
- Release tier: `m4-worker-loop-adapters-pacing` fails without my changes too.
- harnessd park / pipe-client tests need the daemon bundle, which this worktree does not build.
