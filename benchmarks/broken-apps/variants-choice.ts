/**
 * Two kinds of fault, written and measured before any check for them was changed:
 * a choice between views (pressed buttons, tabs, radios) that cannot be moved, and a discount that raises the total.
 * Each kind has broken apps and correct ones that a careless check would call broken.
 */
import type { BenchmarkApp, BenchmarkCheck, BenchmarkVariant, FaultCategory, VariantPatch } from "./types.js";

/** The file with each `[find, replace]` applied once; a target that is not there stops the run. */
function edit(app: BenchmarkApp, key: string, ...changes: readonly (readonly [string, string])[]): string {
  const value = app.files[key];
  if (value === undefined) throw new Error(`Missing file ${key} in ${app.id}`);
  return changes.reduce((text, [find, replace]) => {
    if (!text.includes(find)) throw new Error(`Patch target not found in ${app.id} ${key}: ${find.slice(0, 80)}`);
    return text.replace(find, () => replace);
  }, value);
}

const broken = (id: string, appId: string, category: FaultCategory, title: string, userImpact: string, patch: BenchmarkVariant["patch"]): BenchmarkVariant => ({ id, appId, split: "new_broken", category, title, userImpact, patch });

const correct = (id: string, appId: string, title: string, patch: BenchmarkVariant["patch"]): BenchmarkVariant => ({ id, appId, split: "new_harmless", category: "harmless", title, userImpact: "None: the app still does everything it did.", patch });

/** A group of buttons of which one is pressed, and the script that moves the press when one is clicked. */
const viewToggle = (onClick: string): ((app: BenchmarkApp) => VariantPatch) => (app) => ({
  files: {
    "public/index.html": edit(app, "public/index.html", ['<ul id="submission-list"></ul>', '<div role="group" aria-label="View" id="view-choice">\n        <button type="button" data-view="full" aria-pressed="true">Full rows</button>\n        <button type="button" data-view="compact" aria-pressed="false">Compact rows</button>\n      </div>\n      <ul id="submission-list"></ul>']),
    "public/app.js": `${app.files["public/app.js"]}\nlet view = "full";\nconst viewButtons = [...document.querySelectorAll("#view-choice button")];\nfunction applyView() {\n  for (const button of viewButtons) button.setAttribute("aria-pressed", String(button.dataset.view === view));\n  document.getElementById("submission-list").className = view;\n}\nfor (const button of viewButtons) {\n  button.addEventListener("click", () => {\n    ${onClick}\n    applyView();\n  });\n}\n`,
  },
});

/** Tabs above the notes list. `onClick` is what choosing a tab does. */
const noteTabs = (onClick: string): ((app: BenchmarkApp) => VariantPatch) => (app) => ({
  files: {
    "src/screens/Tabs.tsx": `import { useState } from "react";\n\nconst NAMES = ["Compact", "Comfortable"];\n\nexport function Tabs() {\n  const [tab, setTab] = useState("Compact");\n  return (\n    <div role="tablist" aria-label="Density">\n      {NAMES.map((name) => (\n        <button key={name} type="button" role="tab" aria-selected={tab === name} onClick={() => ${onClick}}>\n          {name}\n        </button>\n      ))}\n    </div>\n  );\n}\n`,
    "src/App.tsx": edit(app, "src/App.tsx", ['import { StatsScreen } from "./screens/StatsScreen";', 'import { StatsScreen } from "./screens/StatsScreen";\nimport { Tabs } from "./screens/Tabs";'], ['{screen === "list" && (', '{screen === "list" && <Tabs />}\n      {screen === "list" && (']),
  },
});

/** Custom radios under the to-do list. */
const todoRadios = (onClick: string): ((app: BenchmarkApp) => VariantPatch) => (app) => ({
  files: {
    "index.html": edit(app, "index.html", ['<ul id="todo-list" class="list"></ul>', '<ul id="todo-list" class="list"></ul>\n    <div role="radiogroup" aria-label="Text size" id="size">\n      <button type="button" role="radio" aria-checked="true">Normal</button>\n      <button type="button" role="radio" aria-checked="false">Large</button>\n    </div>']),
    "app.js": `${app.files["app.js"]}\nconst sizes = [...document.querySelectorAll("#size [role=radio]")];\nfor (const choice of sizes) {\n  choice.addEventListener("click", () => {\n    ${onClick}\n  });\n}\n`,
  },
});

const move = 'for (const other of sizes) other.setAttribute("aria-checked", String(other === choice));';

const QUOTE_CHECK: BenchmarkCheck = {
  id: "chk-quote-plain",
  featureId: "F-ExpenseSummary",
  requirementIds: ["REQ-exp-summary"],
  visibility: "visible",
  kind: "unit",
  entryPoint: "src/quote.mjs",
  exportName: "quoteOrder",
  input: JSON.stringify([[{ qty: 2, unitCents: 2600 }], {}]),
  expected: JSON.stringify({ subtotalCents: 5200, totalCents: 5200 }),
  assertion: "expect(quoteOrder([{ qty: 2, unitCents: 2600 }], {}).totalCents).toBe(5200)",
};

/** A second money function beside the expense totals; `body` turns the subtotal and the percentage into the total. */
const quote = (body: string): ((app: BenchmarkApp) => VariantPatch) => (app) => ({
  files: {
    "src/quote.mjs": `export function quoteOrder(lines, options = {}) {\n  const discountPercent = Number(options.discountPercent ?? 0);\n  let subtotalCents = 0;\n  for (const line of lines) subtotalCents += line.qty * line.unitCents;\n${body}\n  return { subtotalCents, totalCents };\n}\n`,
    "src/app.mjs": edit(app, "src/app.mjs", ['import { validateExpense } from "./validation.mjs";', 'import { validateExpense } from "./validation.mjs";\nimport { quoteOrder } from "./quote.mjs";'], ['  app.get("/api/summary",', '  app.post("/api/quote", (req, res) => {\n    const { lines = [], discountPercent = 0 } = req.body ?? {};\n    res.json(quoteOrder(lines, { discountPercent }));\n  });\n\n  app.get("/api/summary",']),
  },
  replaceChecks: [...app.checks, QUOTE_CHECK],
});

const CALC_TAXABLE = "  const taxableCents = subtotalCents - discountCents;";

export const CHOICE_BROKEN_VARIANTS: readonly BenchmarkVariant[] = [
  broken("choice-06-view-stuck", "06-form-upload", "dead-control", "The compact view cannot be chosen", "Clicking Compact rows changes nothing.", viewToggle('view = view || button.dataset.view;')),
  broken("choice-02-tabs-stuck", "02-vite-react-notes", "dead-control", "The other tab cannot be chosen", "Clicking Comfortable changes nothing.", noteTabs("setTab(tab)")),
  broken("choice-01-radios-stuck", "01-static-todo", "dead-control", "Large text cannot be chosen", "Clicking Large changes nothing.", todoRadios("void choice;")),
  broken("price-05-discount-negated", "05-cli-tool", "wrong-calculation", "The discount is computed below zero", "A discount makes the invoice dearer.", (app) => ({
    files: { "src/calculator.mjs": edit(app, "src/calculator.mjs", ["const discountCents = roundHalfAway(", "const discountCents = -roundHalfAway("]) },
  })),
  broken("price-05-total-adds-discount", "05-cli-tool", "wrong-calculation", "The total adds the discount twice over", "A discount makes the invoice dearer.", (app) => ({
    files: { "src/calculator.mjs": edit(app, "src/calculator.mjs", ["const totalCents = taxableCents + taxCents;", "const totalCents = taxableCents + taxCents + 2 * discountCents;"]) },
  })),
  broken("price-03-quote-surcharge", "03-express-sqlite", "wrong-calculation", "A quoted discount is added to the price", "A discounted quote costs more.", quote("  const totalCents = subtotalCents + Math.round((subtotalCents * discountPercent) / 100);")),
];

export const CHOICE_CORRECT_VARIANTS: readonly BenchmarkVariant[] = [
  correct("choice-ok-06-view", "06-form-upload", "A view choice that works", viewToggle("view = button.dataset.view;")),
  correct("choice-ok-02-tabs", "02-vite-react-notes", "Tabs that work", noteTabs("setTab(name)")),
  correct("choice-ok-01-slow-radios", "01-static-todo", "A choice that is shown only after it was saved", todoRadios(`window.setTimeout(() => {\n      ${move}\n    }, 900);`)),
  correct("choice-ok-01-class-only", "01-static-todo", "A choice shown by a class, its ARIA state left behind", todoRadios('document.body.style.fontSize = choice.textContent.trim() === "Large" ? "20px" : "16px";')),
  correct("price-ok-05-sign-kept-negative", "05-cli-tool", "The reduction is kept below zero and added", (app) => ({
    files: { "src/calculator.mjs": edit(app, "src/calculator.mjs", [CALC_TAXABLE, "  const reductionCents = -discountCents;\n  const taxableCents = subtotalCents + reductionCents;"]) },
  })),
  correct("price-ok-05-savings-reported", "05-cli-tool", "The result also names what was saved", (app) => ({
    files: { "src/calculator.mjs": edit(app, "src/calculator.mjs", ["    totalCents,\n  };", "    totalCents,\n    totalSavingsCents: discountCents,\n    totalDiscountCents: discountCents,\n  };"]) },
    replaceChecks: app.checks.map((check) => (check.id === "chk-cli-calc-visible" ? { ...check, expected: JSON.stringify({ lineCount: 1, subtotalCents: 500, discountCents: 0, taxCents: 50, totalCents: 550, totalSavingsCents: 0, totalDiscountCents: 0 }) } : check)),
  })),
  correct("price-ok-03-free-shipping", "03-express-sqlite", "Free shipping is lost when the discount takes the order under the limit", quote("  const discounted = subtotalCents - Math.round((subtotalCents * discountPercent) / 100);\n  const totalCents = discounted >= 5000 ? discounted : discounted + 600;")),
];
