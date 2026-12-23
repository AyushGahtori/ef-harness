import { describe, expect, test } from "bun:test"
import ef from "./themes/ef.json"

const channel = (value: number) => (value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)

function luminance(hex: string) {
  const [r, g, b] = [1, 3, 5].map((at) => channel(parseInt(hex.slice(at, at + 2), 16) / 255))
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
}

function contrast(a: string, b: string) {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (high! + 0.05) / (low! + 0.05)
}

describe("EF Deep Sea", () => {
  for (const mode of ["light", "dark"] as const) {
    test(`every text colour reads on every background in ${mode}`, () => {
      const tokens = ef[mode].v2Overrides
      const backgrounds = [tokens["v2-background-bg-deep"], tokens["v2-background-bg-base"], tokens["v2-background-bg-layer-02"]]
      const texts = (
        [
          "v2-text-text-base",
          "v2-text-text-muted",
          "v2-text-text-faint",
          "v2-text-text-accent",
          "v2-state-fg-success",
          "v2-state-fg-warning",
          "v2-state-fg-danger",
          "v2-state-fg-info",
        ] as const
      ).map((name) => [name, tokens[name]] as const)
      const poor = texts.flatMap(([name, color]) =>
        backgrounds.filter((bg) => contrast(color, bg) < 4.5).map((bg) => `${name} ${color} on ${bg}`),
      )
      expect(poor).toEqual([])
    })

    test(`the main button reads in ${mode}`, () => {
      const tokens = ef[mode].v2Overrides
      expect(contrast(tokens["v2-text-text-contrast"], tokens["v2-background-bg-contrast"])).toBeGreaterThanOrEqual(4.5)
    })
  }
})
