/**
 * The Reef stage as a React component (spec §3, §8, §12). It mounts one Pixi v8 Application into its host element,
 * fills the host with a pixel stage of the host's own shape (layout/scale.ts), writes the words over it as normal DOM
 * text (overlay/), and wires the scene director,
 * the renderer, the store, visibility, reduced motion, optional sound, and pointer interaction together.
 *
 * Written with createElement (the renderer tsconfig only includes .ts). The stage element is aria-hidden; the
 * announcements go to a separate polite live region beside it.
 */
import { createElement as h, useEffect, useRef, useState, type ReactElement } from "react";
import { Application, Ticker, TextureStyle } from "pixi.js";
// The page forbids eval (its content security policy); without this Pixi cannot start at all.
import "pixi.js/unsafe-eval";
import type { SwarmStore, SwarmState } from "../store/swarmStore.js";
import { useSwarmState } from "../store/swarmStore.js";
import { SceneDirector } from "./director/SceneDirector.js";
import { deriveFrameInput, type FrameInput } from "./director/truth.js";
import { hitTest } from "./interaction/hitTest.js";
import { computeStageFit, STAGE_HEIGHT, STAGE_WIDTH, type StageFit } from "./layout/scale.js";
import { MAX_ROOM_WORKERS } from "./layout/slots.js";
import { buildStageLabels } from "./overlay/labelModel.js";
import { LabelLayer } from "./overlay/labelLayer.js";
import { isFastMotion } from "./render/frameCap.js";
import { FrameScheduler } from "./render/frameScheduler.js";
import { RenderTextures } from "./render/renderTextures.js";
import { SceneRenderer } from "./render/sceneRenderer.js";
import { FrameMeter } from "./runtime/frameMeter.js";
import { REDUCED_MOTION_QUERY, resolveReducedMotion } from "./runtime/reducedMotion.js";
import { ReefSound, type SoundCue } from "./runtime/sound.js";
import "./reef.css";

export interface ReefCanvasProps {
  readonly store: SwarmStore;
  /** Clicking the bottle asks the panel to open the Context tab. */
  readonly onOpenContext?: () => void;
  /** Clicking the Head opens the coordinator detail. */
  readonly onOpenCoordinator?: () => void;
  /** App-level reduced-motion toggle. OR-ed with the OS setting. */
  readonly reducedMotion?: boolean;
  /** Optional sound (WebAudio tones). Off unless the caller enables it. */
  readonly soundEnabled?: boolean;
  /** Receives the frame meter once the canvas is up, for instrumentation (spec §7). */
  readonly onFrameMeter?: (meter: FrameMeter) => void;
}

/** Sound cue for a frame's truth cues. Only hand-off, phase done and error make a sound. */
export function soundForCues(cues: readonly { readonly kind: string }[]): SoundCue | null {
  if (cues.some((c) => c.kind === "handoff")) return "handoff";
  if (cues.some((c) => c.kind === "phaseDone")) return "phaseDone";
  if (cues.some((c) => c.kind === "taskFailed")) return "error";
  return null;
}

/**
 * The sound for one store change, or null. Replay makes no sound: a replayed event was heard when it first happened,
 * and leaving replay (Go live) would otherwise sound every event since the replay began, all at once. The first
 * snapshot and a jump back (hydrate) make none either.
 */
export function soundForChange(
  prev: SwarmState | null,
  next: SwarmState,
  frame: Pick<FrameInput, "hydrate" | "cues">,
): SoundCue | null {
  if (next.ui.replay !== null || (prev !== null && prev.ui.replay !== null)) return null;
  if (frame.hydrate) return null;
  return soundForCues(frame.cues);
}

const SR_ONLY: Readonly<Record<string, string | number>> = {
  position: "absolute",
  width: "1px",
  height: "1px",
  overflow: "hidden",
  clip: "rect(0 0 0 0)",
  whiteSpace: "nowrap",
};

export function ReefCanvas(props: ReefCanvasProps): ReactElement {
  const state = useSwarmState(props.store);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const propsRef = useRef(props);
  propsRef.current = props;
  const [status, setStatus] = useState<"loading" | "ready" | "failed">("loading");
  const liveText = state.ui.announcement?.text ?? "";

  useEffect(() => {
    const host = hostRef.current;
    if (host === null) return undefined;
    const store = propsRef.current.store;

    let disposed = false;
    const app = new Application();
    const textures = new RenderTextures();
    const director = new SceneDirector({ random: Math.random });
    const meter = new FrameMeter();
    const sound = new ReefSound(propsRef.current.soundEnabled ?? false);
    let renderer: SceneRenderer | null = null;
    let prevState: SwarmState | null = null;
    let fit: StageFit | null = null;
    let labels: LabelLayer | null = null;
    let labelState: SwarmState | null = null;
    let labelKey = "";
    let hovered: string | null = null;
    let timerId: ReturnType<typeof setInterval> | null = null;
    let ownsSystemTicker = false;
    const mq = typeof window !== "undefined" && typeof window.matchMedia === "function" ? window.matchMedia(REDUCED_MOTION_QUERY) : null;
    let osReduced = mq?.matches ?? false;
    const isReduced = (): boolean => resolveReducedMotion({ matches: osReduced }, (propsRef.current.reducedMotion ?? false) || document.documentElement.dataset.motion === "reduce");

    TextureStyle.defaultOptions.scaleMode = "nearest";

    /** One frame at scene time nowMs (which stands still while frozen or hidden). Returns whether something is moving fast. */
    const drawFrame = (nowMs: number): boolean => {
      if (renderer === null) return false;
      meter.recordDraw();
      director.tick(nowMs);
      const snap = director.snapshot();
      renderer.update(snap, {
        nowMs,
        reducedMotion: isReduced(),
        hoveredId: hovered,
        selectedId: store.getState().ui.selectedWorkerId,
      });
      app.render();
      // The words change only when the store does or a worker starts another leg, so most frames build nothing.
      const state = store.getState();
      let key = String(snap.standbyCount);
      for (const worker of snap.workers) key += `|${worker.id}:${worker.phase}:${String(worker.benchIndex)}`;
      if (state !== labelState || key !== labelKey) {
        labelState = state;
        labelKey = key;
        if (labels !== null) labels.fade = !isReduced();
        labels?.update(buildStageLabels(state, snap, MAX_ROOM_WORKERS));
      }
      return isFastMotion(snap);
    };

    // Who draws: the Pixi ticker while busy, one 12 Hz timer while still, nothing while hidden or frozen (render/frameScheduler.ts).
    const scheduler = new FrameScheduler(
      {
        // Ticker.system (Pixi scheduler and event ticker) runs its own requestAnimationFrame loop, so it stops with the app ticker.
        startTicker: () => {
          Ticker.system.start();
          app.ticker.start();
        },
        stopTicker: () => {
          app.ticker.stop();
          Ticker.system.stop();
        },
        startTimer: (intervalMs, onTimer) => {
          timerId = setInterval(onTimer, intervalMs);
        },
        stopTimer: () => {
          if (timerId !== null) clearInterval(timerId);
          timerId = null;
        },
        draw: drawFrame,
        trim: () => renderer?.trimPools(),
        reducedMotion: () => isReduced(),
      },
      () => performance.now(),
      typeof document !== "undefined" && document.hidden,
    );

    const applyStore = (): void => {
      const next = store.getState();
      // Any store event wakes the scene at once (back to the ticker on this call).
      scheduler.wake();
      const frame = deriveFrameInput(prevState, next);
      const cue = soundForChange(prevState, next, frame);
      prevState = next;
      director.apply(frame, scheduler.sceneNow());
      // The store owns the shared hovered worker (the panel highlights it too). Follow it here.
      hovered = next.ui.hoveredWorkerId;
      director.setHoveredWorker(hovered);
      if (cue !== null) sound.play(cue);
    };

    const fitToHost = (): void => {
      if (disposed || !app.renderer) return;
      const rect = host.getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1) return;
      const next = computeStageFit(rect.width, rect.height, window.devicePixelRatio || 1);
      if (fit !== null && fit.width === next.width && fit.height === next.height && fit.scale === next.scale) return;
      fit = next;
      // One backing pixel per logical pixel; the browser scales it up by a whole number of device pixels.
      app.renderer.resize(next.width, next.height);
      app.canvas.style.width = `${String(next.cssWidth)}px`;
      app.canvas.style.height = `${String(next.cssHeight)}px`;
      director.setLayout(next.layout);
      renderer?.setLayout(next.layout);
      labels?.setStage(next, rect.height);
      scheduler.wake();
    };

    const onTick = (): void => {
      if (renderer === null) return;
      meter.record(app.ticker.deltaMS);
      scheduler.tick();
    };

    const onVisibility = (): void => {
      if (typeof document === "undefined") return;
      scheduler.setHidden(document.hidden);
    };

    const onMediaChange = (event: MediaQueryListEvent): void => {
      osReduced = event.matches;
    };

    const stagePoint = (event: MouseEvent): { x: number; y: number } | null => {
      if (fit === null) return null;
      const rect = app.canvas.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return null;
      return { x: Math.floor((event.clientX - rect.left) / fit.scale), y: Math.floor((event.clientY - rect.top) / fit.scale) };
    };

    /** The worker whose label is under the pointer, or null. */
    const labelledWorker = (event: MouseEvent): string | null => {
      const target = event.target instanceof Element ? event.target.closest("[data-worker]") : null;
      return target?.getAttribute("data-worker") ?? null;
    };

    const hitAt = (event: MouseEvent): ReturnType<typeof hitTest> | null => {
      const point = stagePoint(event);
      if (point === null || renderer === null || fit === null) return null;
      const labelled = labelledWorker(event);
      return labelled !== null ? { kind: "worker", id: labelled } : hitTest(director.snapshot(), point, fit.layout);
    };

    const onPointerMove = (event: MouseEvent): void => {
      const hit = hitAt(event);
      if (hit === null) return;
      // A worker, or the worker seated at the desk under the pointer, is the hovered worker.
      const next = hit.kind === "worker" ? hit.id : hit.kind === "bench" ? hit.workerId : null;
      if (next !== hovered) {
        scheduler.wake();
        hovered = next;
        director.setHoveredWorker(hovered);
        store.dispatch({ type: "setHoveredWorker", workerId: hovered });
      }
    };

    const onPointerLeave = (): void => {
      if (hovered !== null) scheduler.wake();
      hovered = null;
      director.setHoveredWorker(null);
      store.dispatch({ type: "setHoveredWorker", workerId: null });
    };

    const onClick = (event: MouseEvent): void => {
      const hit = hitAt(event);
      if (hit === null) return;
      if (hit.kind === "worker") store.dispatch({ type: "select", workerId: hit.id });
      else if (hit.kind === "head") propsRef.current.onOpenCoordinator?.();
      else if (hit.kind === "bottle") propsRef.current.onOpenContext?.();
    };

    const onDoubleClick = (event: MouseEvent): void => {
      if (hitAt(event)?.kind === "empty") store.dispatch({ type: "select", workerId: null });
    };

    const resizeObserver = typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => fitToHost()) : null;
    resizeObserver?.observe(host);
    mq?.addEventListener("change", onMediaChange);
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVisibility);
    // A zoom or a move to another screen changes the device pixel ratio without resizing the host.
    if (typeof window !== "undefined") window.addEventListener("resize", fitToHost);
    host.addEventListener("pointermove", onPointerMove);
    host.addEventListener("pointerleave", onPointerLeave);
    host.addEventListener("click", onClick);
    host.addEventListener("dblclick", onDoubleClick);

    applyStore();
    const unsubscribe = store.subscribe(applyStore);

    void app
      .init({
        width: STAGE_WIDTH,
        height: STAGE_HEIGHT,
        // Transparent: the water behind the scene is the stage element's CSS background (reef.css).
        backgroundAlpha: 0,
        antialias: false,
        resolution: 1,
        autoDensity: false,
      })
      .then(() => {
        if (disposed) {
          app.destroy(true, { children: true });
          textures.destroy();
          return;
        }
        host.appendChild(app.canvas);
        app.canvas.style.imageRendering = "pixelated";
        app.canvas.style.position = "absolute";
        app.canvas.style.left = "0";
        app.canvas.style.top = "0";
        labels = new LabelLayer(MAX_ROOM_WORKERS);
        host.appendChild(labels.element);
        renderer = new SceneRenderer(textures);
        app.stage.addChild(renderer.root);
        // Pixi would render every tick. The scheduler draws instead, so Pixi's own render is taken off the ticker.
        app.ticker.remove(app.render, app);
        app.ticker.add(onTick);
        // Pixi starts Ticker.system on any listener add. Its pace now belongs to the scheduler.
        Ticker.system.autoStart = false;
        ownsSystemTicker = true;
        fitToHost();
        propsRef.current.onFrameMeter?.(meter);
        scheduler.start();
        setStatus("ready");
      })
      .catch(() => {
        if (!disposed) setStatus("failed");
      });

    return () => {
      disposed = true;
      unsubscribe();
      resizeObserver?.disconnect();
      mq?.removeEventListener("change", onMediaChange);
      if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVisibility);
      if (typeof window !== "undefined") window.removeEventListener("resize", fitToHost);
      labels?.element.remove();
      host.removeEventListener("pointermove", onPointerMove);
      host.removeEventListener("pointerleave", onPointerLeave);
      host.removeEventListener("click", onClick);
      host.removeEventListener("dblclick", onDoubleClick);
      scheduler.stop();
      if (ownsSystemTicker) Ticker.system.autoStart = true;
      renderer?.destroy();
      renderer = null;
      textures.destroy();
      sound.dispose();
      if (app.renderer) {
        app.destroy({ removeView: true }, { children: false, texture: false, textureSource: false });
      }
    };
  }, []);

  return h(
    "div",
    { className: "reef-root", "data-testid": "ef-reef-root", "data-reef-status": status, style: { position: "relative", width: "100%", height: "100%" } },
    h("div", {
      ref: hostRef,
      className: "reef-stage",
      "aria-hidden": "true",
      // Absolute, so the canvas never props the host open when the window shrinks.
      style: { position: "absolute", inset: 0, overflow: "hidden" },
    }),
    status === "failed"
      ? h("p", { role: "alert", style: { position: "absolute", top: "12px", left: "12px", right: "12px", margin: 0, color: "#dbe7f5" } }, "The reef cannot be drawn on this computer. The panel beside it and the Office view show the same work.")
      : null,
    h("div", { role: "status", "aria-live": "polite", style: SR_ONLY }, liveText),
  );
}
