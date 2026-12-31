/**
 * The stage layout for one logical stage size. The stage takes the shape of its host (see scale.ts), so every desk,
 * the coordinator's table, and every label rectangle is computed here from (width, height). Desks sit in a grid of
 * equal cells around the coordinator in the middle; each cell holds one desk and its own label, so labels can never
 * overlap or leave the stage. Pure numbers: testable without a renderer. All values are logical pixels.
 */

export interface Point {
  readonly x: number;
  readonly y: number;
}

/** Half-open rectangle: a point is inside when x in [x, x+w) and y in [y, y+h). */
export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export type Side = "left" | "right";
export type Row = "far" | "near";

export interface BenchSlot {
  /** 0..9. Stable: a bench keeps its index for the whole run. */
  readonly index: number;
  readonly side: Side;
  /** "far" seats are beside or above the table and route round its end; "near" seats are below it. */
  readonly row: Row;
  /** Worker seat (centre of the worker sprite while resting at the desk). */
  readonly seat: Point;
  /** The grid cell that belongs to this desk. */
  readonly cell: Rect;
  /** Where the desk's text label goes. Above the desk in the top row, below it elsewhere. */
  readonly label: Rect;
}

export interface StageLayout {
  readonly width: number;
  readonly height: number;
  readonly benches: readonly BenchSlot[];
  /** The coordinator's head, centred behind the table. */
  readonly head: Point;
  readonly headRect: Rect;
  /** Workers do not swim through this box. */
  readonly headZone: Rect;
  readonly bottle: Rect;
  readonly bottleMouth: Point;
  readonly table: Rect;
  readonly pad: Point;
  /** Five places at the table. Index 0 is the centre. */
  readonly docks: readonly Point[];
  readonly waypoints: Readonly<Record<Side, Point>>;
  readonly pipes: Readonly<Record<Side, Point>>;
  /** Where the coordinator's text goes (under the table). */
  readonly coordinatorLabel: Rect;
}

export const HEAD_SIZE = 36;
export const BOTTLE_SIZE = { w: 18, h: 30 } as const;
export const TABLE_SIZE = { w: 104, h: 18 } as const;
/** Height of a desk's art: the sign above the monitor down to the desk legs. The seat is at its middle. */
export const DESK_ART_H = 36;
/** Height of the coordinator's art: the top of the head to the foot of the table. */
export const COORDINATOR_ART_H = 44;

export interface LayoutOptions {
  /** Logical height reserved for a desk's label. */
  readonly labelHeight: number;
  /** Logical height reserved for the coordinator's label. */
  readonly coordinatorLabelHeight: number;
  /** The widest a label may grow. */
  readonly labelMaxWidth: number;
  /** Logical gap kept between neighbouring labels. */
  readonly gap: number;
}

export const DEFAULT_OPTIONS: LayoutOptions = { labelHeight: 28, coordinatorLabelHeight: 28, labelMaxWidth: 112, gap: 4 };

interface Cell {
  readonly col: number;
  readonly row: number;
  readonly side: Side;
}

/** Desk order: the first workers sit next to the coordinator and alternate sides. Wide stage: 4 x 3 grid. */
const WIDE_CELLS: readonly Cell[] = [
  { col: 1, row: 0, side: "left" },
  { col: 2, row: 0, side: "right" },
  { col: 1, row: 2, side: "left" },
  { col: 2, row: 2, side: "right" },
  { col: 0, row: 0, side: "left" },
  { col: 3, row: 0, side: "right" },
  { col: 0, row: 1, side: "left" },
  { col: 3, row: 1, side: "right" },
  { col: 0, row: 2, side: "left" },
  { col: 3, row: 2, side: "right" },
];

/** Tall stage: 3 x 4 grid, the coordinator in the two middle cells of the middle column. */
const TALL_CELLS: readonly Cell[] = [
  { col: 1, row: 0, side: "left" },
  { col: 2, row: 0, side: "right" },
  { col: 0, row: 0, side: "left" },
  { col: 1, row: 3, side: "right" },
  { col: 0, row: 1, side: "left" },
  { col: 2, row: 1, side: "right" },
  { col: 0, row: 2, side: "left" },
  { col: 2, row: 2, side: "right" },
  { col: 0, row: 3, side: "left" },
  { col: 2, row: 3, side: "right" },
];

export function gridFor(width: number, height: number): { readonly cols: number; readonly rows: number } {
  return width >= height ? { cols: 4, rows: 3 } : { cols: 3, rows: 4 };
}

export function createLayout(width: number, height: number, options: LayoutOptions = DEFAULT_OPTIONS): StageLayout {
  const { cols, rows } = gridFor(width, height);
  const cellW = width / cols;
  const cellH = height / rows;
  const wide = cols === 4;
  const { gap } = options;

  // The coordinator's block: two cells in the middle.
  const center: Rect = wide
    ? { x: cellW, y: cellH, w: cellW * 2, h: cellH }
    : { x: cellW, y: cellH, w: cellW, h: cellH * 2 };
  const blockH = COORDINATOR_ART_H + options.coordinatorLabelHeight;
  const top = Math.round(center.y + Math.max(0, (center.h - blockH) / 2));
  const cx = Math.round(center.x + center.w / 2);
  const head: Point = { x: cx, y: top + HEAD_SIZE / 2 };
  const headRect: Rect = { x: cx - HEAD_SIZE / 2, y: top, w: HEAD_SIZE, h: HEAD_SIZE };
  const headZone: Rect = { x: cx - 32, y: top - 2, w: 64, h: HEAD_SIZE + 4 };
  const table: Rect = { x: cx - TABLE_SIZE.w / 2, y: top + 26, w: TABLE_SIZE.w, h: TABLE_SIZE.h };
  const bottle: Rect = { x: cx - 42, y: top + 29 - BOTTLE_SIZE.h, w: BOTTLE_SIZE.w, h: BOTTLE_SIZE.h };
  const dockY = top + HEAD_SIZE + 4;
  const docks: Point[] = [0, -24, 24, -46, 46].map((dx) => ({ x: cx + dx, y: dockY }));
  const coordinatorW = Math.min(center.w - gap * 2, options.labelMaxWidth * 1.7);
  const coordinatorLabel: Rect = {
    x: cx - coordinatorW / 2,
    y: Math.min(top + COORDINATOR_ART_H, height - options.coordinatorLabelHeight),
    w: coordinatorW,
    h: options.coordinatorLabelHeight,
  };

  const labelW = Math.min(cellW - gap, options.labelMaxWidth);
  const benches: BenchSlot[] = (wide ? WIDE_CELLS : TALL_CELLS).map((spot, index) => {
    const cell: Rect = { x: spot.col * cellW, y: spot.row * cellH, w: cellW, h: cellH };
    const block = DESK_ART_H + options.labelHeight + 2;
    const pad = Math.max(0, (cellH - block) / 2);
    const above = spot.row === 0;
    const artTop = above ? cell.y + pad + options.labelHeight + 2 : cell.y + pad;
    const seatX = Math.round(cell.x + cellW / 2);
    const seat: Point = { x: seatX, y: Math.round(artTop + DESK_ART_H / 2) };
    const label: Rect = {
      x: seatX - labelW / 2,
      y: above ? cell.y + pad : artTop + DESK_ART_H + 2,
      w: labelW,
      h: options.labelHeight,
    };
    return { index, side: spot.side, row: seat.y < dockY + 12 ? "far" : "near", seat, cell, label };
  });

  return {
    width,
    height,
    benches,
    head,
    headRect,
    headZone,
    bottle,
    bottleMouth: { x: bottle.x + BOTTLE_SIZE.w / 2, y: bottle.y + 3 },
    table,
    pad: { x: cx, y: table.y + 6 },
    docks,
    waypoints: { left: { x: cx - 58, y: dockY }, right: { x: cx + 58, y: dockY } },
    pipes: { left: { x: Math.round(width * 0.29), y: -16 }, right: { x: Math.round(width * 0.71), y: -16 } },
    coordinatorLabel,
  };
}
