// covers: AREA-UI — the ocean theme: the Reef's own art, still when asked, never in the way of words or clicks
import fs from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DashboardShell } from "../../src/dashboard/DashboardShell.js";
import { ReadyCard } from "../../src/dashboard/ReadyCard.js";
import { creatureArt, floorArt, FLOOR_ROWS, signArt, type CreatureMood } from "../../src/ocean/art.js";
import { Creature, EmptyPage, ReefEdge } from "../../src/ocean/Ocean.js";
import { SPLASH_ART_FILE, splashArtSource } from "../../src/ocean/splash-art.js";
import { ActivityStore } from "../../src/shell/activity-store.js";
import { ManualClock } from "../../src/shell/clock.js";
import { createDaemonSnapshot, DaemonStore } from "../../src/shell/daemon-store.js";
import type { CenterTabId } from "../../src/shell/types.js";

const read = (path: string): string => fs.readFileSync(new URL(`../../../../${path}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const OCEAN_CSS = read("apps/renderer/src/ocean/ocean.css");
const SPLASH_DIR = "opencode/packages/desktop/src/renderer/startup";
const SPLASH_TSX = read(`${SPLASH_DIR}/splash.tsx`);
const SPLASH_CSS = read(`${SPLASH_DIR}/splash.css`);
const MOODS: readonly CreatureMood[] = ["asleep", "awake", "happy", "sad", "waving"];

describe("the worker", () => {
  it("has its own picture for each mood, hidden from screen readers", () => {
    const pictures = MOODS.map((mood) => renderToStaticMarkup(createElement(Creature, { mood })));
    expect(new Set(pictures).size).toBe(MOODS.length);
    pictures.forEach((html, index) => {
      expect(html).toContain(`data-mood="${MOODS[index] as string}"`);
      expect(html).toContain('aria-hidden="true"');
      expect(html).toContain("<path");
      expect(html.includes("ef-snore")).toBe(MOODS[index] === "asleep");
    });
    expect(creatureArt("happy", 0)).toBe(creatureArt("happy", 0));
  });

  it("sleeps on an empty page, beside words that carry the meaning", () => {
    const html = renderToStaticMarkup(createElement(EmptyPage, { title: "No tasks yet", line: "Nothing so far." }));
    expect(html).toContain('data-mood="asleep"');
    expect(html.replace(/<[^>]+>/g, " ")).toMatch(/No tasks yet\s+Nothing so far\./);
  });

  it("gets the done tick only for an app that was really tried", () => {
    const card = (app: string) => {
      const view = new DaemonStore({
        clock: new ManualClock(),
        initial: createDaemonSnapshot({
          projectInfo: { projectId: "p1", workItemId: "w1", workspaceDir: "C:/w", title: "shop", phase: "complete", stateDbPath: "C:/s.db", turnCount: 1, hasActiveCard: false },
          work: { planning: false, building: false, lastBuild: "completed", app },
        } as never),
      }).view();
      return renderToStaticMarkup(createElement(ReadyCard, { view, onCommand: () => {}, onOpenApp: () => {} }));
    };
    expect(card("ready")).toContain('data-sign="done"');
    expect(card("untried")).toContain('data-sign="waiting"');
    expect(card("issues")).toContain('data-sign="failed"');
    for (const app of ["untried", "issues", "unknown"]) expect(card(app)).not.toContain('data-sign="done"');
    expect(signArt("done")).not.toEqual(signArt("failed"));
  });
});

describe("the scenery", () => {
  const shell = (activeTab: CenterTabId) =>
    renderToStaticMarkup(
      createElement(DashboardShell, {
        activeTab,
        view: new DaemonStore({ clock: new ManualClock(), initial: createDaemonSnapshot() }).view(),
        projects: [],
        canvasStatus: "connected",
        latestCanvasReply: null,
        onSelectTab: () => {},
        onCommand: () => {},
        onDispatchCanvasRpc: () => {},
        onSendPointToFix: () => false,
        activity: new ActivityStore(),
      }),
    );

  it("is hidden from screen readers and never takes a click", () => {
    expect(renderToStaticMarkup(createElement(ReefEdge))).toMatch(/^<div class="ef-reef-edge" aria-hidden="true">/);
    expect(OCEAN_CSS).toMatch(/\.ef-reef-edge \{[^}]*pointer-events: none;/);
    expect(OCEAN_CSS).toMatch(/\.ef-burst \{[^}]*pointer-events: none;/);
    expect(SPLASH_CSS).toMatch(/\.ef-splash-sea \{[^}]*pointer-events: none;/);
  });

  it("is on the Board and the Office and not behind logs, forms or figures", () => {
    for (const tab of ["now", "board", "office"] as const) expect(shell(tab)).toContain("ef-reef-edge");
    for (const tab of ["diagnostics", "models", "connections", "canvas", "swarm"] as const) expect(shell(tab)).not.toContain("ef-reef-edge");
  });

  it("keeps the dim text at 4.5:1 over every scenery colour it can pass behind", () => {
    const rgb = (hex: string) => [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));
    const light = (c: number[]) => {
      const [r, g, b] = c.map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)) as [number, number, number];
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const contrast = (a: number[], b: number[]) => (Math.max(light(a), light(b)) + 0.05) / (Math.min(light(a), light(b)) + 0.05);
    const number = (pattern: RegExp) => Number(pattern.exec(OCEAN_CSS)?.[1]);
    // The page's words scroll above this margin; only the floor's rows higher than it can be behind them.
    const margin = number(/\.ef-dash-panel \{[^}]*margin-bottom: (\d+)px/);
    const rows = Math.ceil((FLOOR_ROWS * 3 - margin) / 3);
    const behind = new Set<string>();
    for (const piece of ["left", "right", "middle"] as const) {
      for (const path of floorArt(piece).paths) {
        const ys = [...path.d.matchAll(/M\d+ (\d+)/g)].map((match) => Number(match[1]));
        if (ys.some((y) => y < rows)) behind.add(path.fill);
      }
    }
    expect(behind.size).toBeGreaterThan(0);

    const lightFills = new Map([...OCEAN_CSS.matchAll(/\[data-theme="light"\] \.ef-reef-\w+ path\[fill="(#\w+)"\] \{ fill: (#\w+); \}/g)].map((m) => [m[1], m[2]]));
    const themes = [
      { text: "#8291a8", base: "#0c1724", kelp: number(/\n {2}--ef-kelp-opacity: ([\d.]+)/), floor: number(/\n {2}--ef-floor-opacity: ([\d.]+)/), fill: (hex: string) => hex },
      {
        text: "#57657a",
        base: "#eaf5f9",
        kelp: number(/\.ef-reef-edge \{ --ef-kelp-opacity: ([\d.]+)/),
        floor: number(/--ef-floor-opacity: ([\d.]+); \}\n\[data-theme="light"\]/),
        fill: (hex: string) => lightFills.get(hex) ?? hex,
      },
    ];
    for (const theme of themes) {
      const seen = [...[...behind].map((hex) => [theme.fill(hex), theme.floor] as const), [theme.fill("#236b66"), theme.kelp] as const];
      for (const [hex, opacity] of seen) {
        const mixed = rgb(hex).map((v, i) => v * opacity + (rgb(theme.base)[i] as number) * (1 - opacity));
        expect(contrast(rgb(theme.text), mixed), `${hex} at ${String(opacity)} under ${theme.text}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});

describe("stillness", () => {
  it("animates only transforms and opacity", () => {
    for (const css of [OCEAN_CSS, SPLASH_CSS]) {
      const frames = [...css.matchAll(/@keyframes [\w-]+ \{((?:[^{}]*\{[^{}]*\})*)\s*\}/g)].map((match) => match[1] as string);
      expect(frames.length).toBeGreaterThan(0);
      for (const body of frames) {
        for (const property of body.matchAll(/([a-z-]+)\s*:/g)) expect(["transform", "opacity"]).toContain(property[1]);
      }
    }
  });

  it("stops under reduced motion, under the app's own setting, and while the window is hidden", () => {
    for (const css of [OCEAN_CSS, SPLASH_CSS]) {
      expect(css).toContain("@media (prefers-reduced-motion: reduce)");
      expect(css).toContain(':root[data-motion="reduce"]');
    }
    const still = OCEAN_CSS.slice(OCEAN_CSS.indexOf("@media (prefers-reduced-motion"));
    for (const moving of [".ef-creature-body", ".ef-snore", ".ef-reef-kelp", ".ef-bubble", ".ef-burst i", ".ef-progress-fill"]) {
      expect(still.split(':root[data-motion="reduce"]')[0]).toContain(moving);
      expect(still.slice(still.indexOf(':root[data-motion="reduce"]'))).toContain(moving);
    }
    expect(OCEAN_CSS).toMatch(/data-page-hidden="true"\][^{]*\{ animation-play-state: paused/);
  });
});

describe("the opening screen", () => {
  it("is drawn from the Reef's current art", () => {
    expect(read(SPLASH_ART_FILE), "run node apps/renderer/scripts/generate-splash-art.mjs").toBe(splashArtSource());
  });

  it("keeps what startup relies on", () => {
    expect(SPLASH_TSX).toContain('data-component={props.firstLaunch ? "first-launch-splash" : "startup-splash"}');
    expect(SPLASH_TSX).toContain('data-drawing={props.firstLaunch && props.drawingPaused ? "pending" : "running"}');
    expect(SPLASH_TSX).toContain('if (event.animationName === "startup-inko-in") props.onDrawEnd()');
    expect(SPLASH_CSS).toContain("animation: startup-inko-in 600ms ease-out both;");
    // Waking up is CSS alone: no timer or wait can hold the app back.
    expect(SPLASH_TSX).not.toMatch(/setTimeout|setInterval|requestAnimationFrame|await /);
    const names = [...SPLASH_CSS.matchAll(/@keyframes ([\w-]+)/g)].map((match) => match[1]);
    expect(names.filter((name) => name !== "startup-inko-in").every((name) => name?.startsWith("ef-splash-"))).toBe(true);
    for (const line of ["Starting…", "Connecting…", "Opening your projects…"]) expect(SPLASH_TSX).toContain(line);
  });
});
