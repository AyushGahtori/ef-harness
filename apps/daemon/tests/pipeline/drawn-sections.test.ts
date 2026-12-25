import { expect, it } from "vitest";

import { withDrawnSections } from "../../src/pipeline/planning-plan-views.js";

const drawn = "# System architecture\n\n## Overview\n\nShort.\n\n## How people get around\n\n| Page | For |\n| --- | --- |\n| `/` | anyone |\n\n## Browser and server\n\n- pages: browser\n";

it("keeps what code draws when the model retells the architecture", () => {
  const written = "# Shop architecture\n\nProse.\n\n## Features\n\nText.\n\n## Open questions and not in scope\n\nNone.\n\n## Where to go next\n\nLinks.\n";
  const out = withDrawnSections(written, drawn);
  expect([...out.matchAll(/^## (.+)$/gm)].map((match) => match[1])).toEqual(["Features", "How people get around", "Browser and server", "Open questions and not in scope", "Where to go next"]);
  expect(out).toContain("| `/` | anyone |");
  expect(out).not.toContain("Short.");
  // A document kept from an earlier run gets nothing twice.
  expect(withDrawnSections(out, drawn)).toBe(out);
});
