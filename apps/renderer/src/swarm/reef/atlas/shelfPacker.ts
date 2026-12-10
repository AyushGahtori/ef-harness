/**
 * Shelf packer for the atlas sheets. Pure: no Pixi, so the packing rules are tested in node. Rectangles go left to
 * right along a shelf; a shelf is as tall as its tallest rectangle; when a sheet is full the next shelf opens, and
 * when that is full the next sheet opens. Each rectangle is followed by a gutter, so nearest-neighbour sampling of
 * one sprite never reads a neighbour's pixels.
 */

export interface SheetSlot {
  readonly sheet: number;
  readonly x: number;
  readonly y: number;
}

interface SheetState {
  shelfY: number;
  shelfH: number;
  cursorX: number;
}

export class ShelfPacker {
  private readonly sheets: SheetState[] = [];

  constructor(
    readonly size: number,
    readonly gutter: number = 1,
  ) {
    if (!Number.isInteger(size) || size < 1) throw new RangeError(`sheet size must be a positive integer, got ${String(size)}`);
    if (!Number.isInteger(gutter) || gutter < 0) throw new RangeError(`gutter must be a non-negative integer, got ${String(gutter)}`);
  }

  get sheetCount(): number {
    return this.sheets.length;
  }

  /** Reserves a width x height rectangle (plus gutter) and returns where it sits. Opens a new sheet when none has room. */
  place(width: number, height: number): SheetSlot {
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
      throw new RangeError(`rectangle must be a positive integer size, got ${String(width)}x${String(height)}`);
    }
    const w = width + this.gutter;
    const h = height + this.gutter;
    if (w > this.size || h > this.size) throw new RangeError(`${String(width)}x${String(height)} does not fit a ${String(this.size)} px sheet`);
    for (let index = 0; index < this.sheets.length; index += 1) {
      const slot = this.tryPlace(this.sheets[index] as SheetState, index, w, h);
      if (slot !== null) return slot;
    }
    this.sheets.push({ shelfY: 0, shelfH: 0, cursorX: 0 });
    const last = this.sheets.length - 1;
    const slot = this.tryPlace(this.sheets[last] as SheetState, last, w, h);
    if (slot === null) throw new Error("shelf packer: an empty sheet must take a rectangle that fits the sheet");
    return slot;
  }

  private tryPlace(sheet: SheetState, index: number, w: number, h: number): SheetSlot | null {
    if (sheet.cursorX + w <= this.size && sheet.shelfY + Math.max(sheet.shelfH, h) <= this.size) {
      const slot = { sheet: index, x: sheet.cursorX, y: sheet.shelfY };
      sheet.cursorX += w;
      sheet.shelfH = Math.max(sheet.shelfH, h);
      return slot;
    }
    const nextY = sheet.shelfY + sheet.shelfH;
    if (nextY + h <= this.size) {
      sheet.shelfY = nextY;
      sheet.shelfH = h;
      sheet.cursorX = w;
      return { sheet: index, x: 0, y: nextY };
    }
    return null;
  }
}
