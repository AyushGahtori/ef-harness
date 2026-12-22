// covers: AREA-EXEC — a screen check is never satisfied by a made-up source file; it names things on a real page
import { describe, expect, it } from "vitest";
import { classifyEntryPoint, deriveStubPath, materializeContractStubs, type AcceptanceCheckSpec } from "../../src/execution/acceptance-checks.js";
import { routeOf, uiLocators } from "../../src/execution/browser-check.js";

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
});
