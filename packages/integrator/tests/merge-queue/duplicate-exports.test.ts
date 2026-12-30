import { describe, expect, it } from "vitest";
import { scanDuplicateExportsInSource } from "../../src/merge-queue/audit.js";

describe("V2 P3.3 MergirafSemi duplicate-export merge gate", () => {
  it("catches duplicate value exports and duplicate default exports", () => {
    const src = `
      export function formatPrice(cents: number) { return String(cents); }
      export const formatPrice = (cents: number) => String(cents);
      export default function App() { return null; }
      export default function App2() { return null; }
    `;
    const findings = scanDuplicateExportsInSource("src/routes.tsx", src);
    expect(findings.some((f) => f.includes('duplicate value export "formatPrice"'))).toBe(true);
    expect(findings.some((f) => f.includes("duplicate default export"))).toBe(true);
  });

  it("allows valid TS function overloads and type+value declaration merging", () => {
    const src = `
      export type Task = { id: string };
      export const Task = { create: (id: string): Task => ({ id }) };
      export function parse(input: string): number;
      export function parse(input: number): number;
      export function parse(input: string | number): number {
        return Number(input);
      }
      export interface RouteMap { path: string; }
      export interface RouteMap { method: string; }
    `;
    expect(scanDuplicateExportsInSource("src/types.ts", src)).toEqual([]);
  });
});
