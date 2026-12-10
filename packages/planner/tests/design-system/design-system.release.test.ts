// covers: AREA-PLAN — design-system full scaffold builds (release-tier timing)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  DesignSystemScaffoldBuilder,
  productionBundle,
  runPhase0DesignSystem,
  STYLEGUIDE_VIEWPORTS,
  StyleguideRouteVerifier,
} from "../../src/design-system/index.js";

function tempRoot(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "ef-ds-release-"));
}

describe("design system scaffold (release)", () => {
  const builder = new DesignSystemScaffoldBuilder();

  it("writes a locked greenfield kit and strips the styleguide from production", async () => {
    const root = tempRoot();
    const packageJson = JSON.stringify({ name: "app", private: true, dependencies: { react: "19.0.0" } });
    fs.writeFileSync(path.join(root, "package.json"), packageJson);
    try {
      const plan = await builder.build({
        projectRoot: root,
        projectKind: "web",
        tags: ["print"],
        screenSpecs: [
          {
            templateId: "list-detail",
            components: [{ primitive: "Table" }, { primitive: "Button" }],
          },
        ],
      });
      expect(plan.ok).toBe(true);
      expect(plan.skipped).toBe(false);
      expect(plan.packageJsonUntouched).toBe(true);
      expect(fs.readFileSync(path.join(root, "package.json"), "utf8")).toBe(packageJson);
      expect(plan.contrastOk).toBe(true);
      expect(plan.verification?.ok).toBe(true);
      expect(plan.verification?.consoleErrors).toEqual([]);
      expect(plan.verification?.pageErrors).toEqual([]);
      expect(plan.verification?.axeSerious).toEqual([]);
      expect(plan.verification?.productionExcluded).toBe(true);
      expect(plan.verification?.guardPresent).toBe(true);
      expect(plan.verification?.viewports).toEqual(expect.arrayContaining([375, 1440]));
      expect(plan.verification?.screenshotCasIds.length).toBe(STYLEGUIDE_VIEWPORTS.length * 2);
      expect(new Set(plan.verification?.screenshotCasIds).size).toBeGreaterThan(0);
      const route = fs.readFileSync(path.join(root, "src/routes/__styleguide.tsx"), "utf8");
      expect(route).toContain("import.meta.env.DEV");
      expect(route).toContain("NODE_ENV !== 'production'");
      expect(route).toContain('data-ef-styleguide="root"');
      expect(route).toContain("PrintLayout");
      expect(fs.existsSync(path.join(root, "src/components/layouts/print-layout.tsx"))).toBe(true);
      expect(fs.existsSync(path.join(root, "src/components/ui/button.tsx"))).toBe(true);
      const button = fs.readFileSync(path.join(root, "src/components/ui/button.tsx"), "utf8");
      expect(button).not.toMatch(/#[0-9A-Fa-f]{6}/);
      const css = fs.readFileSync(path.join(root, "src/styles/tokens.css"), "utf8");
      expect(css).not.toContain("linear-gradient");
      expect(css).not.toContain("@font-face");
      const bundled = productionBundle(plan.files);
      expect(bundled).not.toContain("data-ef-styleguide");
      const leaked = plan.files.map((file) => file.contents).join("\n");
      expect((await new StyleguideRouteVerifier().verify({
        routeSource: route,
        css,
        productionBundle: leaked,
        themes: ["light", "dark"],
        requiredNames: ["Button"],
        surfaceHex: { light: "#F8FAFC", dark: "#0F172A" },
      })).productionExcluded).toBe(false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("exposes the phase 0 slot through the same builder", async () => {
    const root = tempRoot();
    try {
      const plan = await runPhase0DesignSystem({ projectRoot: root, projectKind: "web" });
      expect(plan.slot).toBe("P0.4");
      expect(plan.ok).toBe(true);
      expect(plan.verification?.screenshotCasIds.length).toBeGreaterThan(0);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});