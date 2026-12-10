// covers: AREA-UI — board keyboard, actions, contrast and axe-core on the cockpit board in Chromium
// covers: AREA-UI — composer page: a typed message leaves the box and the live controls are routed
// covers: AREA-SWARM — Office semantic mirror passes axe-core in Chromium
// covers: AREA-SWARM — graph and replay in Chromium: arrow keys move focus, a click selects the worker, play and scrub work
// covers: AREA-SWARM — ReefCanvas mounts a canvas that fits its host and unmount removes it
// covers: AREA-SWARM — Reef stage in Chromium: a non-blank canvas, a frame meter, the integer-scale refit
// covers: AREA-SWARM — Reef views in Chromium: four views by click and key, focus ring, reduced motion, axe-core
// covers: AREA-SWARM — swarm panel passes axe-core on every tab and on the graph in each mode
// covers: AREA-SWARM — swarmRuntime in Chromium: the placeholder becomes a kept container, and detach removes it
// covers: AREA-SWARM — SwarmView in Chromium: resizer, collapse to a pill, reconnect banner, live region, axe-core
// covers: AREA-SWARM — SwarmView replay in Chromium: 4x playback, view switch during replay, Go live stops the clock
// One system file for every browser check (TEST-SPEED-PLAN lane 4): each step module registers its describes here and
// all of them share the test kit's one Chromium per worker (support/shared-browser.ts).
import { vi } from "vitest";
import { startBundleQueue } from "./support/shared-browser.js";

// Static imports would hoist above this and register all concurrent tests while maxConcurrency is still 5.
// Four at a time. Eight made the resize and 4x playback miss their bounds.
vi.setConfig({ maxConcurrency: 4 });

const warmChromium = import("@ef-harness/test-kit").then((kit) => kit.newPage().then((testPage) => testPage.close()));

await Promise.all([
  warmChromium,
  import("./cockpit-board/accessibility.steps.js"),
  import("./office-a11y/accessibility.steps.js"),
  import("./shell/composer-page.steps.js"),
  import("./swarm/graphReplay.browser.steps.js"),
  import("./swarm/reef/reefCanvas.mount.steps.js"),
  import("./swarm/reef/reefSmoke.browser.steps.js"),
  import("./swarm/reefViews.browser.steps.js"),
  import("./swarm/swarm.a11y.steps.js"),
  import("./swarm/swarmRuntime.browser.steps.js"),
  import("./swarm/swarmView.browser.steps.js"),
  import("./swarm/swarmViewReplay.browser.steps.js"),
]);

// One esbuild at a time. Not awaited: suites that already have their bundle run while the next bundle is built.
startBundleQueue();