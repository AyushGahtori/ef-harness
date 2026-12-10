# L2 reef sleep audit

Static read on 2026-12-10. No test edit, no product edit, no vitest.

Searched `apps/renderer/tests/reef.system.test.ts`, `apps/renderer/tests/swarm/reef/**`, `apps/renderer/tests/swarm/reefViews.browser.steps.ts`, `apps/renderer/tests/swarm/reefViews.test.ts`, `apps/renderer/tests/swarm/reefViewsRender.test.ts`, and `apps/renderer/tests/swarm/reefSound.test.ts` for `setTimeout`, `sleep(`, `page.waitForTimeout`, and hardcoded delay promises.

## Locked timing (not remeasured)

Reef result stays **42/42**, official vitest Duration **12.24s**, budget file time **10.56s**. A later restore run of 15.44s is not the locked number. Target ≤15s is met on 12.24s. Mutation later ran the same evening: width expectation 960→961 in `reefSmoke.browser.steps.ts` failed (`expected 960 to be 961`), the line was restored to `toBe(960)`, and the restore run passed 42/0 in 23.71s (file 21.73s). That pair is not a new wall.

`reefRecord.release.test.ts` is not imported by `reef.system.test.ts`. Its 1s settle and 10s recording are outside that 12.24s number.

## Fixed sleeps

### 1. Intentional — do not replace

`apps/renderer/tests/swarm/reef/reefCanvas.mount.steps.ts` lines 127–133.

After unmount, the test samples `__raf` and resolves a page promise with `setTimeout(..., 300)`. The comment on line 127 states why: Playwright's `waitForFunction` poll uses `requestAnimationFrame`, and this page counts rAF, so a poll would move the counter the assertion is watching. The 300ms gap is how the test shows the ticker stayed stopped (`host.__raf === from`, then the outer count is still `stopped`).

A `waitFor` or event is not safe here. Leave the `setTimeout`.

### 2. Fixed settle — a condition wait would be safe for the assertions

`apps/renderer/tests/swarm/reef/reefRecord.release.test.ts` line 17: `await page.waitForTimeout(1_000)`.

The comment says the first frames and the hand-off beats should settle before the recording starts. `openStage` (`reefSmoke.support.ts` lines 98–104) already waits until `.reef-root` is `data-reef-status="ready"`. The test then only asserts `rafFps > 0`, meter `samples > 0`, and no errors.

A `waitForFunction` on `__reefMeter.size > 0` would be safe for those assertions. `reefSmoke.browser.steps.ts` line 27 already waits that way. There is no exposed event for "hand-off beats settled", so dropping the 1s would start the 10s window earlier and change the logged fps, not the pass/fail checks. This file was not edited: reef tests cannot be re-run this wave.

### 3. Fixed duration that is the measurement — do not replace

`apps/renderer/tests/swarm/reef/reefRecord.release.test.ts` lines 19–32, duration `RECORD_MS` from `apps/renderer/tests/swarm/reef/reefSmoke.support.ts` line 14 (`10_000`).

The page promise counts rAF until `performance.now() - start >= durationMs`, then resolves fps. The file header calls this a release timing run, not a fast test. A `waitFor` would remove the ten-second window the test exists to record.

## Reviewed, not a fixed sleep

- `reefSmoke.browser.steps.ts` lines 45–65: promise resolves on the second `requestAnimationFrame`. No millisecond sleep. `SHORT_RECORD_MS` (`1_500` in `reefSmoke.support.ts` line 15) is unused; the smoke path does not wait 1.5s.
- `reefViews.browser.steps.ts` lines 169–174: in-page loop yields one rAF until the view predicate holds, or throws after 5s. Deadline, not a sleep.
- `reefViews.browser.steps.ts` lines 234–250: `waitForFunction` on `__raf`, with 1.5s and 3s failure bounds. Not a sleep on the passing path.
- `reef.system.test.ts`, `reefViews.test.ts`, `reefViewsRender.test.ts`, `reefSound.test.ts`, and the other files under `apps/renderer/tests/swarm/reef/`: no `setTimeout`, `sleep(`, `page.waitForTimeout`, or millisecond delay promise.

## Test edit, not made

`reefViews.browser.steps.ts` lines 238–243 wait until `__raf` equals the sample taken after leaving Reef. `openPanel` (lines 122–129) counts every `requestAnimationFrame`, including a Playwright poll. That is the same hazard `reefCanvas.mount.steps.ts` avoids. If the ticker is still scheduling when the wait starts, the poll increments `__raf` and equality cannot succeed, so the call fails at the 1.5s timeout. The locked 42/42 run means the immediate check already saw a stable count, so this is not spending 1.5s on the green path and is not required for ≤15s.

If that assertion flakes later, sample `__raf` and use the same in-page `setTimeout` 300ms stability check as `reefCanvas.mount.steps.ts` lines 127–135. Do not switch it to `waitForFunction`. No edit this wave.

## Product

No product edit. No product bug in the files read.
