// covers: AREA-EXEC — a screen check is never satisfied by a made-up source file; it names things on a real page
import { describe, expect, it } from "vitest";
import { classifyEntryPoint, deriveStubPath, materializeContractStubs, type AcceptanceCheckSpec } from "../../src/execution/acceptance-checks.js";
import { needsSteps, routeOf, uiLocators } from "../../src/execution/browser-check.js";
import { stepsSignedInOn, unseenAfterSteps } from "../../src/execution/build-coordinator-final-audit.js";

const spec = (entryPoint: string, assertion = ""): AcceptanceCheckSpec => ({
  checkId: "chk-books",
  checkVersion: 1,
  requirementId: "REQ-books",
  visibility: "visible",
  kind: "ui",
  surface: "browser",
  entryPoint,
  input: "",
  expected: { ok: true },
  assertion,
});

describe("UI checks have no stub file", () => {
  it("a browser check derives no path, whatever way it is written", () => {
    for (const entry of ["role=button[name=Save]", "/books", "/books role=link[name=Home]", "#save", "BookList"]) {
      expect(classifyEntryPoint(entry, "browser")).toBe("ui_selector");
      expect(deriveStubPath(spec(entry))).toBeNull();
    }
    expect(materializeContractStubs("C:/nowhere", [spec("/books")])).toEqual([]);
  });

  it("a check that names a source file, or an API route, still has one", () => {
    expect(deriveStubPath({ ...spec("src/books/list.ts"), surface: "unit" })).toBe("src/books/list.ts");
    expect(deriveStubPath({ ...spec("GET /api/books"), surface: "api" })).toContain("api/books");
  });

  it("reads the route and what must be on the page from the check", () => {
    expect(routeOf("/books role=button[name=Add]")).toBe("/books");
    expect(routeOf("role=button[name=Add]")).toBe("/");
    expect(uiLocators(spec("/books role=button[name=Add book]", "expect(screen.getByRole('heading', { name: /reading list/i })).toBeVisible(); expect(screen.queryByText('No books')).not.toBeInTheDocument()"))).toEqual([
      { by: "role", value: "button", name: "Add book" },
      { by: "role", value: "heading", name: "reading list" },
      { by: "text", value: "No books", absent: true },
    ]);
    expect(uiLocators(spec("/", "expect(screen.getByLabelText('Title')).toBeVisible(); expect(screen.getByTestId(\"save\")).toBeVisible()"))).toEqual([
      { by: "label", value: "Title" },
      { by: "testid", value: "save" },
    ]);
  });

  it("does not look on a freshly opened page for what shows only after typing, clicking or waiting", () => {
    const row = { entryPoint: "/ role=checkbox[name=Buy milk]", input: "add a task named Buy milk and open the page", expected: "Buy milk", assertion: "expect(page.getByRole('checkbox', { name: 'Buy milk' })).toBeVisible()" };
    const blank = { entryPoint: "/ role=textbox[name=Task title]", input: "type only spaces in Task title and press Add task", expected: "Enter a task title", assertion: "expect(page.getByText('Enter a task title')).toBeVisible()" };
    const loading = { entryPoint: "/ role=main[name=web]", input: "hold the task list response for one second and open the page", expected: "Loading...", assertion: "expect(page.getByText('Loading...')).toBeVisible()" };
    const empty = { entryPoint: "/ role=main[name=web]", input: "open the page with no tasks saved", expected: "No tasks yet", assertion: "expect(page.getByText('No tasks yet')).toBeVisible()" };
    expect(uiLocators(row)).toEqual([]);
    expect(uiLocators(blank)).toEqual([{ by: "role", value: "textbox", name: "Task title" }]);
    expect(uiLocators(loading)).toEqual([{ by: "role", value: "main" }]);
    expect(uiLocators(empty)).toEqual([{ by: "role", value: "main" }, { by: "text", value: "No tasks yet" }]);
    for (const input of ["", "[]", "/books", "open the page", "open the root page with no tasks saved"]) expect(needsSteps({ input })).toBe(false);

    // What nobody saw is named, never counted as seen.
    const journeys = [{ featureId: "F-Web", steps: [{ do: "expectText", text: "Enter a task title" }, { do: "expect", target: "role=checkbox[name=Buy milk]" }] }];
    expect(unseenAfterSteps([row, blank, loading, empty], journeys, [{ featureId: "F-Web", status: "passed" }])).toEqual(['that "Loading..." is shown (hold the task list response for one second and open the page)']);
    expect(unseenAfterSteps([row], journeys, [{ featureId: "F-Web", status: "failed" }])).toHaveLength(1);
  });

  it("does not expect an order, a product or a refusal on the page of a fresh app", () => {
    const ready = { entryPoint: "/owner/orders role=button[name=Mark ready for Ann]", input: "one placed order for Ann at 10:00", expected: '"Mark ready for Ann"', assertion: "expect(page.getByRole('button', { name: 'Mark ready for Ann' })).toBeVisible()" };
    const collected = { entryPoint: "/owner/orders role=button[name=Mark collected for Ben]", input: "one placed order for Ben", expected: '"The order is not ready yet"', assertion: "expect(page.getByText('The order is not ready yet')).toBeVisible()" };
    const refused = { entryPoint: "/owner/products role=button[name=Add product]", input: "empty name", expected: '"The name is required"', assertion: "expect(page.getByText('The name is required')).toBeVisible()" };
    expect(uiLocators(ready)).toEqual([]);
    expect(uiLocators(collected)).toEqual([]);
    expect(uiLocators(refused)).toEqual([{ by: "role", value: "button", name: "Add product" }]);
    for (const input of ["no products", "nothing saved yet", "empty list", "the visitor opens the page", "first visit"]) expect(needsSteps({ input }), input).toBe(false);
    const journeys = [{ featureId: "F-Board", steps: [{ do: "expect", target: "role=button[name=Mark ready for Ann]" }] }];
    expect(unseenAfterSteps([ready, collected], journeys, [{ featureId: "F-Board", status: "passed" }])).toEqual(['that "The order is not ready yet" is shown (one placed order for Ben)']);
  });

  it("knows which pages a journey opens signed in", () => {
    const journeys = [{ steps: [{ do: "goto", path: "/open" }, { do: "fill", target: "label=Password", value: "x" }, { do: "goto", path: "/owner/products" }, { do: "click", target: "role=button[name=Add product]" }] }];
    expect(stepsSignedInOn("/owner/products", journeys)).toContain("add product");
    expect(stepsSignedInOn("/open", journeys)).toBeNull();
    expect(stepsSignedInOn("/other", journeys)).toBeNull();
  });
  it("looks for the expected words when it cannot tell whether something had to happen first", () => {
    const check = (input: string) => ({ entryPoint: "/", input, expected: "Fresh bread every day", assertion: "visible" });
    const words = { by: "text", value: "Fresh bread every day" };
    for (const input of ["open the page", "the home page", "Visitor on the front page", "a fresh app", "GET /"]) {
      expect(needsSteps({ input }), input).toBe(false);
      expect(uiLocators(check(input)), input).toEqual([words]);
    }
    // Nothing explains why the words would be missing: not seeing them fails.
    expect(uiLocators(check("Startseite öffnen"))).toEqual([words]);
    // Something might: the words are looked for, and not seeing them is named instead.
    expect(uiLocators(check("a returning customer of the Corner Bakery"))).toEqual([{ ...words, unsure: true }]);
    for (const input of ["a bread named Sourdough at 4.50 euros is available", "one placed order for Ann", "empty name", "ann@example.org and her password", "two products"]) {
      expect(needsSteps({ input }), input).toBe(true);
    }
  });

  it("drops a named control only when the word of the name comes in as data", () => {
    const locators = (entry: string, input: string) => uiLocators({ entryPoint: `/ ${entry}`, input, expected: "x" });
    expect(locators("role=button[name=Order]", "one placed order, with the Order button shown")).toHaveLength(1);
    expect(locators("role=button[name=Mark ready for Ann]", "one placed order for Ann")).toEqual([]);
    expect(locators("role=link[name=Sourdough]", "a bread named Sourdough is available")).toEqual([]);
    expect(locators("role=link[name=Rye]", 'one saved bread "Rye"')).toEqual([]);
  });

  it("counts a part as seen only when a journey clicks it or expects it, not when its name stands anywhere", () => {
    const steps = [{ do: "goto", path: "/login" }, { do: "fill", target: "label=Password", value: "x" }, { do: "goto", path: "/owner/orders" }, { do: "expectText", text: "No orders yet" }];
    const seen = stepsSignedInOn("/owner/orders", [{ steps }])!;
    expect(seen).toContain("no orders yet");
    for (const name of ["orders\"", "goto", "path", "password", "target"]) expect(seen, name).not.toContain(name);
    expect(stepsSignedInOn("/owner/orders", [{ steps: steps.slice(0, 3) }])).toBe("");
    const check = { entryPoint: "/owner/orders", input: "one placed order", expected: "Orders" };
    expect(unseenAfterSteps([check], [{ featureId: "F", steps: steps.slice(0, 3) }], [{ featureId: "F", status: "passed" }])).toHaveLength(1);
  });
});
