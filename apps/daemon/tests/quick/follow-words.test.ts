// covers: B14 — which written words a small change replaced
import { describe, expect, it } from "vitest";
import { changedWords } from "../../src/chat/follow-words.js";

const diff = (before: string, after: string) => `--- a/x.tsx\n+++ b/x.tsx\n@@ -1 +1 @@\n${before.split("\n").map((line) => `-${line}`).join("\n")}\n${after.split("\n").map((line) => `+${line}`).join("\n")}\n`;

describe("changedWords", () => {
  it("finds the words in quotes and between tags, and leaves the others on the line", () => {
    expect(changedWords(diff("{busy ? 'Adding...' : 'Add task'}", "{busy ? 'Adding...' : 'Save'}"))).toEqual([["Add task", "Save"]]);
    expect(changedWords(diff("<button>Add task</button>", "<button>Save</button>"))).toEqual([["Add task", "Save"]]);
  });
  it("finds nothing in a rewritten block or a changed path", () => {
    expect(changedWords(diff("a('One')", "a('Two')\nb('Three')"))).toEqual([]);
    expect(changedWords(diff("import x from './one.js'", "import x from './two.js'"))).toEqual([]);
  });
});
