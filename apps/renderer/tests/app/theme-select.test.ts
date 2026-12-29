import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ThemeSelect } from "../../src/dashboard/ThemeSelect.js";

describe("ThemeSelect", () => {
  it("renders a custom themed combobox button with the selected label and no native select", () => {
    const html = renderToStaticMarkup(
      React.createElement(ThemeSelect, {
        "aria-label": "Model",
        "data-field": "key-provider",
        value: "deepseek-flash",
        options: [
          { value: "deepseek-flash", label: "deepseek-flash" },
          { value: "deepseek-v4-pro", label: "deepseek-v4-pro" },
        ],
        onChange: () => undefined,
      }),
    );
    expect(html).not.toContain("<select");
    expect(html).toContain('role="combobox"');
    expect(html).toContain('aria-haspopup="listbox"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('data-field="key-provider"');
    expect(html).toContain('data-value="deepseek-flash"');
    expect(html).toContain("deepseek-flash");
  });

  it("renders placeholder text when the value does not match an option and respects disabled", () => {
    const html = renderToStaticMarkup(
      React.createElement(ThemeSelect, {
        value: "",
        placeholder: "Choose a model",
        disabled: true,
        options: [{ value: "a", label: "Option A" }],
        onChange: () => undefined,
      }),
    );
    expect(html).toContain("Choose a model");
    expect(html).toContain("disabled");
  });
});
