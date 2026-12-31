/**
 * The words on the stage: normal DOM text over the pixel canvas, one label per desk inside that desk's own grid cell,
 * the coordinator's label under the table, and a one-line banner when nothing runs. A label touches the DOM only when
 * what it says changes, so a still scene costs nothing.
 */
import type { StageFit } from "../layout/scale.js";
import type { Rect } from "../layout/geometry.js";
import type { DeskState } from "./deskState.js";
import type { DeskLabel, StageLabels } from "./labelModel.js";

/** One outline per state, so the state reads without colour. 12 x 12 view box. */
const SHAPES: Readonly<Record<DeskState, string>> = {
  empty: '<rect x="1.5" y="1.5" width="9" height="9" fill="none" stroke="currentColor" stroke-dasharray="2 1.5"/>',
  idle: '<circle cx="6" cy="6" r="4.5" fill="none" stroke="currentColor" stroke-width="1.5"/>',
  working: '<path d="M2.5 1.5 11 6 2.5 10.5Z" fill="currentColor"/>',
  checking: '<circle cx="5" cy="5" r="3.4" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M7.5 7.5 11 11" stroke="currentColor" stroke-width="2"/>',
  waiting: '<circle cx="6" cy="6" r="5.8" fill="currentColor"/><path d="M4.2 4.6Q4.4 2.7 6.1 2.8Q8 3 7.6 4.7Q7.3 5.6 6 6.2V7.2M6 8.6v1.2" fill="none" stroke="#06121f" stroke-width="1.4"/>',
  blocked: '<path d="M3.5 0h5L12 3.5v5L8.5 12h-5L0 8.5v-5Z" fill="currentColor"/><path d="M2.8 6h6.4" stroke="#06121f" stroke-width="2.2"/>',
  failed: '<path d="M6 0 12 11H0Z" fill="currentColor"/><path d="M6 3.8v3.4M6 8.4v1.4" stroke="#06121f" stroke-width="1.6"/>',
  done: '<rect width="12" height="12" rx="1.5" fill="currentColor"/><path d="M2.5 6.2 5 8.8 9.6 3.5" fill="none" stroke="#06121f" stroke-width="1.8"/>',
};

/** A label under this many CSS pixels wide sets its head line tighter. */
const NARROW_LABEL_PX = 170;

interface DeskNodes {
  readonly root: HTMLDivElement;
  readonly shape: SVGSVGElement;
  readonly name: HTMLSpanElement;
  readonly word: HTMLSpanElement;
  readonly task: HTMLDivElement;
  readonly now: HTMLDivElement;
  key: string;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, parent: HTMLElement): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  parent.appendChild(node);
  return node;
}

export class LabelLayer {
  readonly element: HTMLDivElement;
  private readonly desks: DeskNodes[] = [];
  private readonly coordinator: HTMLDivElement;
  private readonly phase: HTMLDivElement;
  private readonly bar: HTMLDivElement;
  private readonly fill: HTMLDivElement;
  private readonly progress: HTMLDivElement;
  private readonly note: HTMLDivElement;
  private readonly banner: HTMLDivElement;
  private coordinatorKey = "";
  /** False under reduced motion: words then change at once. */
  fade = true;
  private bannerKey: string | null = null;

  constructor(deskCount: number) {
    this.element = document.createElement("div");
    this.element.className = "reef-labels";
    this.element.style.cssText = "position:absolute;inset:0;overflow:hidden;";
    for (let i = 0; i < deskCount; i += 1) {
      const root = el("div", "reef-desk", this.element);
      root.style.position = "absolute";
      const head = el("div", "reef-desk-head", root);
      const shape = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      shape.setAttribute("viewBox", "0 0 12 12");
      shape.setAttribute("class", "reef-shape");
      head.appendChild(shape);
      const name = el("span", "reef-name", head);
      const word = el("span", "reef-word", head);
      const task = el("div", "reef-task", root);
      const now = el("div", "reef-now", root);
      this.desks.push({ root, shape, name, word, task, now, key: "" });
    }
    this.coordinator = el("div", "reef-coordinator", this.element);
    this.coordinator.style.position = "absolute";
    this.phase = el("div", "reef-phase", this.coordinator);
    this.bar = el("div", "reef-bar", this.coordinator);
    this.fill = el("div", "reef-bar-fill", this.bar);
    this.progress = el("div", "reef-progress", this.coordinator);
    this.note = el("div", "reef-note", this.coordinator);
    this.banner = el("div", "reef-banner", this.element);
    this.banner.hidden = true;
  }

  /** Puts every label in its rectangle for a stage size. */
  setStage(fit: StageFit, hostHeight: number): void {
    const { scale, layout, density } = fit;
    this.element.dataset["density"] = density;
    this.element.dataset["large"] = String(fit.large);
    this.element.dataset["narrow"] = String((layout.benches[0]?.label.w ?? 0) * scale < NARROW_LABEL_PX);
    const place = (node: HTMLElement, rect: Rect): void => {
      node.style.left = `${String(Math.round(rect.x * scale))}px`;
      node.style.top = `${String(Math.round(rect.y * scale))}px`;
      node.style.width = `${String(Math.floor(rect.w * scale))}px`;
      node.style.height = `${String(Math.floor(rect.h * scale))}px`;
    };
    this.desks.forEach((desk, index) => {
      const bench = layout.benches[index];
      if (bench === undefined) return;
      place(desk.root, bench.label);
      // The top row's label sits against its desk below it; every other label against the desk above it.
      desk.root.dataset["place"] = bench.label.y < bench.seat.y ? "above" : "below";
    });
    place(this.coordinator, layout.coordinatorLabel);
    this.banner.style.top = `${String(Math.floor(hostHeight - 40))}px`;
  }

  update(labels: StageLabels): void {
    labels.desks.forEach((label) => {
      const desk = this.desks[label.benchIndex];
      if (desk === undefined) return;
      this.updateDesk(desk, label);
    });
    const c = labels.coordinator;
    const key = `${c.phase}|${String(c.done)}|${String(c.total)}|${c.progress}|${c.note}|${String(c.alert)}`;
    if (key !== this.coordinatorKey) {
      this.coordinatorKey = key;
      this.phase.textContent = c.phase;
      this.bar.hidden = c.progress === "";
      this.fill.style.width = `${String(c.total === 0 ? 0 : (c.done / c.total) * 100)}%`;
      this.progress.textContent = c.progress;
      this.note.textContent = c.note;
      this.note.dataset["alert"] = String(c.alert);
      this.coordinator.title = [c.phase, c.progress, c.note].filter(Boolean).join("\n");
    }
    if (labels.banner !== this.bannerKey) {
      this.bannerKey = labels.banner;
      this.banner.hidden = labels.banner === null;
      this.banner.textContent = labels.banner ?? "";
    }
  }

  private updateDesk(desk: DeskNodes, label: DeskLabel): void {
    const key = `${label.workerId ?? ""}|${label.state}|${label.name}|${label.task}|${label.now}|${String(label.selected)}`;
    if (key === desk.key) return;
    // Words change with a short fade; they never move.
    if (desk.key !== "" && this.fade && label.workerId !== null) desk.root.animate?.([{ opacity: 0.45 }, { opacity: 1 }], 220);
    desk.key = key;
    desk.root.dataset["state"] = label.state;
    desk.root.dataset["selected"] = String(label.selected);
    if (label.workerId === null) delete desk.root.dataset["worker"];
    else desk.root.dataset["worker"] = label.workerId;
    desk.shape.innerHTML = SHAPES[label.state];
    desk.name.textContent = label.name;
    desk.word.textContent = label.word;
    desk.task.textContent = label.task;
    desk.now.textContent = label.now;
    desk.root.title = label.workerId === null ? "" : `${label.name}: ${label.word}\n${label.task}\n${label.now}`;
  }
}
