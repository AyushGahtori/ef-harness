import { useEffect, useRef } from "react";
import { ATLAS } from "../swarm/reef/atlas/catalog.js";
import { rasterizeText } from "../swarm/reef/atlas/font.js";
import { POSE_FRAMES, ROLE_ACCESSORY_KEYS } from "../swarm/reef/atlas/octling.js";
import {
  CONFETTI_COLORS,
  ENVELOPE_FOLD_STAGES,
  MAX_PAPER_SHEETS,
  PAD_FRAMES,
  SCREEN_FRAMES,
  WATER_HEIGHT,
  WATER_WAVE_FRAMES,
} from "../swarm/reef/atlas/props.js";
import type { Raster } from "../swarm/reef/atlas/raster.js";
import { AtlasRegistry } from "../swarm/reef/atlas/registry.js";
import { SceneDirector, type SceneBubble, type SceneSnapshot, type WorkerSnapshot } from "../swarm/reef/director/SceneDirector.js";
import { deriveFrameInput } from "../swarm/reef/director/truth.js";
import { hitTest } from "../swarm/reef/interaction/hitTest.js";
import { STAGE_HEIGHT, STAGE_WIDTH } from "../swarm/reef/layout/scale.js";
import { BENCHES, BOTTLE_SPRITE, HEAD_SPRITE, PAD, TABLE } from "../swarm/reef/layout/slots.js";
import { C, HUE_SLOTS } from "../swarm/reef/palette.js";
import { BlinkClock, arcIntervalMs, breathFrame } from "../swarm/reef/render/motion.js";
import { ARC_LENGTH_MS, headFace, motionOffset, poseForWorker } from "../swarm/reef/render/sceneRenderer.js";
import { createRng } from "../swarm/reef/director/random.js";
import { hueFor } from "../swarm/panel/common/pixelOctopus.js";
import type { SwarmState, SwarmStore } from "../swarm/store/swarmStore.js";

export interface ReefStageOverlayMeta {
  readonly projectTitle: string;
  readonly activeStage: string;
  readonly activeAction: string;
  readonly activeArtifact: string;
  readonly activeAgentName: string;
  readonly activeModel: string;
  readonly stepIndex: number;
  readonly totalSteps: number;
  readonly featureCount: number;
  readonly taskCount: number;
  readonly checkCount: number;
  readonly contextCount: number;
  readonly spendUsd: number;
  readonly capUsd: number;
  readonly playing: boolean;
}

export interface ReefStage2DProps {
  readonly store: SwarmStore;
  readonly meta?: ReefStageOverlayMeta;
  readonly onOpenContext?: () => void;
  readonly onOpenCoordinator?: () => void;
}

interface AmbientBubble {
  x: number;
  y: number;
  r: number;
  speed: number;
  wobbleAmp: number;
  wobbleFreq: number;
  phase: number;
  alpha: number;
}

interface PlanktonMote {
  x: number;
  y: number;
  r: number;
  vx: number;
  vy: number;
  phase: number;
  hue: string;
}

interface DataPulse {
  fromX: number;
  fromY: number;
  ctrlX: number;
  ctrlY: number;
  toX: number;
  toY: number;
  t: number;
  speed: number;
  color: string;
  radius: number;
}

function rasterToCanvas(raster: Raster): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = raster.width;
  canvas.height = raster.height;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    const rgba = raster.toRgba();
    const img = ctx.createImageData(raster.width, raster.height);
    img.data.set(rgba);
    ctx.putImageData(img, 0, 0);
  }
  return canvas;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function titleCaseHandle(handle: string): string {
  return handle
    .split(/[\s_-]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function truncateText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, Math.max(1, maxChars - 1))}…`;
}

function verbColor(verb: string): string {
  const v = verb.toLowerCase();
  if (v.includes("write") || v.includes("edit")) return "#22d3ee";
  if (v.includes("plan") || v.includes("arch")) return "#a78bfa";
  if (v.includes("test") || v.includes("verif")) return "#34d399";
  if (v.includes("search") || v.includes("read")) return "#60a5fa";
  return "#fbbf24";
}

function statusDotColor(phase: string): string {
  if (phase === "error") return "#fb7185";
  if (phase === "waiting") return "#fbbf24";
  if (phase === "done") return "#34d399";
  if (phase === "working" || phase === "swimToTable" || phase === "swimToBench" || phase === "arriving") return "#22d3ee";
  return "#64748b";
}

/**
 * Full-bleed HiDPI HTML5 Canvas2D renderer for the exact EF Reef pixel-art atlas
 * (`faces.ts`, `octling.ts`, `props.ts`, `catalog.ts`, `SceneDirector`) with smooth 60fps
 * sub-pixel interpolation, glowing Bezier knowledge packets, rising underwater ambience,
 * and crisp HiDPI live HUD overlays.
 */
export function ReefStage2D({ store, meta, onOpenContext, onOpenCoordinator }: ReefStage2DProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const callbacksRef = useRef({ onOpenContext, onOpenCoordinator });
  callbacksRef.current = { onOpenContext, onOpenCoordinator };
  const metaRef = useRef<ReefStageOverlayMeta | undefined>(meta);
  metaRef.current = meta;

  useEffect(() => {
    const host = hostRef.current;
    const canvas = canvasRef.current;
    if (!host || !canvas) return undefined;
    const ctx = canvas.getContext("2d");
    if (!ctx) return undefined;

    const atlas = new AtlasRegistry<HTMLCanvasElement>(
      (raster) => rasterToCanvas(raster),
      () => undefined,
    );
    const labelCache = new Map<string, HTMLCanvasElement>();
    const getPixelLabel = (text: string, color: number = C.ink): HTMLCanvasElement => {
      const clean = text.length > 0 ? text : " ";
      const key = `${String(color)}|${clean}`;
      let hit = labelCache.get(key);
      if (!hit) {
        hit = rasterToCanvas(rasterizeText(clean, color));
        if (labelCache.size > 160) labelCache.clear();
        labelCache.set(key, hit);
      }
      return hit;
    };

    const director = new SceneDirector({ random: Math.random });
    const blink = new BlinkClock(createRng(0x5eed));
    const rng = createRng(0x7eef);

    let prevState: SwarmState | null = null;
    let hovered: string | null = null;
    let viewW = 960;
    let viewH = 540;
    let dpr = Math.min(2, window.devicePixelRatio || 1);
    let scale = 1.4;
    let ox = 0;
    let oy = 0;
    let rafId = 0;
    const startWallMs = performance.now();
    let lastWallMs = startWallMs;

    // Smooth interpolated state for buttery 60fps transitions
    const smoothPos = new Map<string, { x: number; y: number }>();
    let smoothFill = 0.25;
    let lastPulseSpawnMs = 0;
    let bottleRipple = 0;

    // Ambient full-viewport underwater particles
    const bubbles: AmbientBubble[] = Array.from({ length: 34 }, () => ({
      x: rng(),
      y: rng(),
      r: 1.8 + rng() * 3.8,
      speed: 0.025 + rng() * 0.045,
      wobbleAmp: 4 + rng() * 10,
      wobbleFreq: 0.9 + rng() * 1.4,
      phase: rng() * Math.PI * 2,
      alpha: 0.14 + rng() * 0.26,
    }));

    const motes: PlanktonMote[] = Array.from({ length: 40 }, () => ({
      x: rng(),
      y: rng(),
      r: 1.0 + rng() * 2.0,
      vx: (rng() - 0.5) * 0.012,
      vy: -0.005 - rng() * 0.01,
      phase: rng() * Math.PI * 2,
      hue: rng() > 0.45 ? "#38bdf8" : "#818cf8",
    }));

    const pulses: DataPulse[] = [];

    const syncStore = (): void => {
      const next = store.getState();
      const frame = deriveFrameInput(prevState, next);
      prevState = next;
      director.apply(frame, performance.now() - startWallMs);
      hovered = next.ui.hoveredWorkerId;
      director.setHoveredWorker(hovered);
    };

    const fit = (): void => {
      const rect = host.getBoundingClientRect();
      if (rect.width < 10 || rect.height < 10) return;
      viewW = rect.width;
      viewH = rect.height;
      dpr = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = Math.max(1, Math.round(viewW * dpr));
      canvas.height = Math.max(1, Math.round(viewH * dpr));
      canvas.style.width = `${String(viewW)}px`;
      canvas.style.height = `${String(viewH)}px`;

      // Smooth full-viewport responsive fit (no integer lock to 1x!)
      const padX = Math.min(28, viewW * 0.025);
      const padY = Math.min(26, viewH * 0.035);
      scale = Math.max(0.75, Math.min((viewW - padX * 2) / STAGE_WIDTH, (viewH - padY * 2) / STAGE_HEIGHT));
      ox = (viewW - STAGE_WIDTH * scale) / 2;
      oy = (viewH - STAGE_HEIGHT * scale) / 2 + Math.min(8, viewH * 0.01);
    };

    const drawPixel = (
      img: HTMLCanvasElement,
      sx: number,
      sy: number,
      sw = img.width,
      sh = img.height,
    ): void => {
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(img, ox + sx * scale, oy + sy * scale, sw * scale, sh * scale);
    };

    const drawPixelCrop = (
      img: HTMLCanvasElement,
      cx: number,
      cy: number,
      cw: number,
      ch: number,
      sx: number,
      sy: number,
    ): void => {
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(img, cx, cy, cw, ch, ox + sx * scale, oy + sy * scale, cw * scale, ch * scale);
    };

    const renderFrame = (wallNow: number): void => {
      const dt = Math.min(0.05, Math.max(0.001, (wallNow - lastWallMs) / 1000));
      lastWallMs = wallNow;
      const nowMs = wallNow - startWallMs;

      director.tick(nowMs);
      const snap: SceneSnapshot = director.snapshot();
      const stateNow = store.getState();
      const currentMeta = metaRef.current;

      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      // 1. Full-bleed deep ocean reef gradient (fills 100% of container!)
      const bgGrad = ctx.createLinearGradient(0, 0, 0, viewH);
      bgGrad.addColorStop(0, "#071326");
      bgGrad.addColorStop(0.5, "#0a1a32");
      bgGrad.addColorStop(1, "#06101f");
      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, 0, viewW, viewH);

      // Subtle underwater dot/caustic grid texture
      const bottleCx = ox + (BOTTLE_SPRITE.x + 24) * scale;
      const bottleCy = oy + (BOTTLE_SPRITE.y + 42) * scale;
      const tableCx = ox + (TABLE.x + 104) * scale;
      const tableCy = oy + (TABLE.y + 34) * scale;

      const aura = ctx.createRadialGradient(
        bottleCx,
        bottleCy,
        12 * scale,
        bottleCx,
        bottleCy,
        240 * scale,
      );
      aura.addColorStop(0, "rgba(34, 211, 238, 0.16)");
      aura.addColorStop(0.45, "rgba(99, 102, 241, 0.07)");
      aura.addColorStop(1, "rgba(6, 16, 31, 0)");
      ctx.fillStyle = aura;
      ctx.fillRect(0, 0, viewW, viewH);

      // 2. Smoothly shimmering full-height diagonal light shafts
      ctx.save();
      for (let i = 0; i < 4; i += 1) {
        const sway = Math.sin(nowMs * 0.00055 + i * 1.7) * 18;
        const baseX = viewW * (0.14 + i * 0.24) + sway;
        const beamW = (46 + (i % 2) * 26) * Math.max(1, scale * 0.75);
        const alpha = 0.032 + 0.018 * Math.sin(nowMs * 0.0011 + i * 2.1);
        const beamGrad = ctx.createLinearGradient(baseX, 0, baseX + 110, viewH);
        beamGrad.addColorStop(0, `rgba(125, 211, 252, ${String(alpha * 1.6)})`);
        beamGrad.addColorStop(0.65, `rgba(56, 189, 248, ${String(alpha * 0.7)})`);
        beamGrad.addColorStop(1, "rgba(56, 189, 248, 0)");
        ctx.fillStyle = beamGrad;
        ctx.beginPath();
        ctx.moveTo(baseX, 0);
        ctx.lineTo(baseX + beamW, 0);
        ctx.lineTo(baseX + beamW + 125, viewH);
        ctx.lineTo(baseX + 85, viewH);
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();

      // 3. Full-width pixel-art kelp forest along bottom edge with smooth underwater sway
      const kelpFrame = Math.floor(nowMs / 280) % 4;
      const kelpCount = Math.max(5, Math.ceil(viewW / (145 * scale)) + 1);
      for (let k = 0; k < kelpCount; k += 1) {
        const kelpImg = atlas.get(ATLAS.kelp(k % 3, kelpFrame));
        const swayPx = Math.sin(nowMs * 0.0016 + k * 1.4) * 3.5;
        const kx = (k / Math.max(1, kelpCount - 1)) * (viewW - kelpImg.width * scale * 0.6) + swayPx;
        const ky = viewH - kelpImg.height * scale * 0.92;
        ctx.save();
        ctx.globalAlpha = 0.72;
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(kelpImg, kx, ky, kelpImg.width * scale, kelpImg.height * scale);
        ctx.restore();
      }

      // 4. Drifting bioluminescent plankton motes (full viewport, smooth 60fps)
      ctx.save();
      ctx.imageSmoothingEnabled = true;
      for (const m of motes) {
        m.x += m.vx * dt;
        m.y += m.vy * dt;
        if (m.y < -0.04) {
          m.y = 1.04;
          m.x = rng();
        }
        if (m.x < -0.04) m.x = 1.04;
        if (m.x > 1.04) m.x = -0.04;
        const px = m.x * viewW + Math.sin(nowMs * 0.0015 + m.phase) * 8;
        const py = m.y * viewH;
        const pulse = 0.2 + 0.35 * (0.5 + 0.5 * Math.sin(nowMs * 0.0028 + m.phase));
        ctx.globalAlpha = pulse;
        ctx.fillStyle = m.hue;
        ctx.beginPath();
        ctx.arc(px, py, m.r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();

      // 5. Knowledge Bottle behind Inko (smoothly interpolated water level + soft glow + wave)
      smoothFill += (snap.bottle.fill - smoothFill) * Math.min(1, dt * 5.5);
      bottleRipple = Math.max(0, bottleRipple - dt * 1.6);
      const bottleBob = Math.sin(nowMs * 0.0018) * 1.1;

      const glowImg = atlas.get(ATLAS.glow(snap.bottle.glow));
      ctx.save();
      ctx.globalAlpha = 0.8 + 0.2 * Math.sin(nowMs * 0.003);
      drawPixel(
        glowImg,
        BOTTLE_SPRITE.x + 24 - Math.floor(glowImg.width / 2),
        BOTTLE_SPRITE.y + 40 - Math.floor(glowImg.height / 2) + bottleBob,
      );
      ctx.restore();
      drawPixel(atlas.get(ATLAS.bottleBack()), BOTTLE_SPRITE.x, BOTTLE_SPRITE.y + bottleBob);

      const waterLevel = Math.max(2, Math.round(smoothFill * WATER_HEIGHT));
      if (waterLevel > 0) {
        const wave = Math.floor(nowMs / 130) % WATER_WAVE_FRAMES;
        const waterImg = atlas.get(ATLAS.water(wave));
        const cropH = Math.min(waterLevel, waterImg.height);
        drawPixelCrop(
          waterImg,
          0,
          waterImg.height - cropH,
          waterImg.width,
          cropH,
          BOTTLE_SPRITE.x + 9,
          BOTTLE_SPRITE.y + BOTTLE_SPRITE.h - 6 - cropH + bottleBob,
        );
        // Smooth water surface shimmer line inside bottle
        const surfaceY = oy + (BOTTLE_SPRITE.y + BOTTLE_SPRITE.h - 6 - cropH + bottleBob) * scale;
        ctx.save();
        ctx.strokeStyle = `rgba(165, 243, 252, ${String(0.45 + bottleRipple * 0.45)})`;
        ctx.lineWidth = Math.max(1.5, scale * 0.9);
        ctx.beginPath();
        ctx.moveTo(ox + (BOTTLE_SPRITE.x + 10) * scale, surfaceY);
        ctx.lineTo(ox + (BOTTLE_SPRITE.x + 38) * scale, surfaceY);
        ctx.stroke();
        ctx.restore();
      }
      const period = arcIntervalMs(snap.bottle.arcLoad);
      if (period !== null && nowMs % period < ARC_LENGTH_MS) {
        const arcImg = atlas.get(ATLAS.arc(Math.floor(nowMs / 85) % 3, snap.bottle.glow));
        drawPixel(arcImg, BOTTLE_SPRITE.x + 36, BOTTLE_SPRITE.y - 6 + bottleBob);
      }
      drawPixel(atlas.get(ATLAS.bottleFront()), BOTTLE_SPRITE.x, BOTTLE_SPRITE.y + snap.bottle.dipPx + bottleBob);

      // 6. Inko — Head Octopus (smooth harmonic float + expressive face + blink)
      const inkoBob = Math.sin(nowMs * 0.0024) * 1.9;
      const headImg = atlas.get(ATLAS.head(breathFrame(nowMs, false)));
      drawPixel(headImg, HEAD_SPRITE.x, HEAD_SPRITE.y + inkoBob);
      const targetFace = headFace(snap);
      const blinkClosed = !snap.head.nodding && blink.isClosed(nowMs);
      drawPixel(atlas.get(ATLAS.face(targetFace.mood, blinkClosed)), HEAD_SPRITE.x, HEAD_SPRITE.y + inkoBob);

      // 7. Big Coral Table + paper stack + bell + control pad
      drawPixel(atlas.get(ATLAS.table()), TABLE.x, TABLE.y);
      const sheets = Math.min(MAX_PAPER_SHEETS, Math.max(snap.bottle.openTasks, currentMeta ? Math.min(8, currentMeta.featureCount) : 0));
      if (sheets > 0) {
        const paperImg = atlas.get(ATLAS.paper());
        const ph = Math.max(1, Math.round((sheets / MAX_PAPER_SHEETS) * paperImg.height));
        drawPixelCrop(
          paperImg,
          0,
          paperImg.height - ph,
          paperImg.width,
          ph,
          TABLE.x + 24,
          TABLE.y + 6 - ph,
        );
      }
      drawPixel(atlas.get(ATLAS.bell(snap.bottle.questionsPending > 0)), TABLE.x + 186, TABLE.y - 6);
      const padImg = atlas.get(ATLAS.pad(Math.floor(nowMs / 180) % PAD_FRAMES));
      drawPixel(padImg, PAD.x - Math.floor(padImg.width / 2), PAD.y - Math.floor(padImg.height / 2));

      // 8. Spawn smooth glowing Bezier data packets between working octlings <-> Inko / Bottle
      const activeWorkers = snap.workers.filter((w) => w.phase !== "standby" && w.phase !== "gone");
      if (nowMs - lastPulseSpawnMs > (currentMeta?.playing ? 260 : 520) && activeWorkers.length > 0 && pulses.length < 18) {
        lastPulseSpawnMs = nowMs;
        const workingOnes = activeWorkers.filter(
          (w) => w.phase === "working" || w.phase === "swimToTable" || w.phase === "swimToBench" || w.phase === "requesting",
        );
        const pool = workingOnes.length > 0 ? workingOnes : activeWorkers;
        const pick = pool[Math.floor(nowMs / 300) % pool.length]!;
        const sp = smoothPos.get(pick.id) ?? { x: pick.x, y: pick.y };
        const workerScreenX = ox + sp.x * scale;
        const workerScreenY = oy + (sp.y - 6) * scale;
        const toBottle = Math.floor(nowMs / 250) % 2 === 0;
        const endX = toBottle ? bottleCx : tableCx;
        const endY = toBottle ? bottleCy - 6 * scale : tableCy - 14 * scale;
        const fromX = toBottle ? workerScreenX : tableCx;
        const fromY = toBottle ? workerScreenY : tableCy - 14 * scale;
        const destX = toBottle ? endX : workerScreenX;
        const destY = toBottle ? endY : workerScreenY;
        const midX = (fromX + destX) / 2;
        const midY = Math.min(fromY, destY) - (36 + (pick.hueSlot % 3) * 14) * scale;
        pulses.push({
          fromX,
          fromY,
          ctrlX: midX,
          ctrlY: midY,
          toX: destX,
          toY: destY,
          t: 0,
          speed: 0.72 + (pick.hueSlot % 3) * 0.12,
          color: hueFor(pick.hueSlot),
          radius: Math.max(2.6, 2.2 * scale),
        });
      }

      // Draw subtle curved neural/coordination filaments from Inko's table to every occupied desk
      ctx.save();
      ctx.imageSmoothingEnabled = true;
      for (const worker of activeWorkers) {
        const sp = smoothPos.get(worker.id) ?? { x: worker.x, y: worker.y };
        const wx = ox + sp.x * scale;
        const wy = oy + (sp.y + 4) * scale;
        const isHot = worker.phase === "working" || worker.id === stateNow.ui.selectedWorkerId || worker.id === hovered;
        ctx.strokeStyle = isHot ? "rgba(34, 211, 238, 0.24)" : "rgba(148, 163, 184, 0.08)";
        ctx.lineWidth = isHot ? Math.max(1.2, 0.85 * scale) : 1;
        ctx.setLineDash(isHot ? [4, 5] : [3, 6]);
        ctx.lineDashOffset = -(nowMs * 0.025);
        ctx.beginPath();
        ctx.moveTo(tableCx, tableCy - 6 * scale);
        ctx.quadraticCurveTo((tableCx + wx) / 2, Math.min(tableCy, wy) - 24 * scale, wx, wy);
        ctx.stroke();
      }
      ctx.restore();

      // 9. Wooden desks / benches around the coral table + soft active monitor glow
      const screenFrame = Math.floor(nowMs / 180) % SCREEN_FRAMES;
      const occupant = new Map<number, WorkerSnapshot>();
      for (const worker of activeWorkers) {
        if (worker.benchIndex !== null) {
          occupant.set(worker.benchIndex, worker);
        }
      }
      BENCHES.forEach((bench, index) => {
        const worker = occupant.get(index);
        const hue = worker?.hueSlot ?? index % HUE_SLOTS;
        const screen = worker?.screen ?? "off";
        if (worker && (worker.phase === "working" || worker.phase === "requesting" || worker.phase === "receiving")) {
          const glowPulse = 0.14 + 0.07 * Math.sin(nowMs * 0.006 + index);
          const gx = ox + bench.seat.x * scale;
          const gy = oy + (bench.seat.y - 4) * scale;
          const screenGlow = ctx.createRadialGradient(gx, gy, 2, gx, gy, 26 * scale);
          screenGlow.addColorStop(0, `rgba(34, 211, 238, ${String(glowPulse)})`);
          screenGlow.addColorStop(1, "rgba(34, 211, 238, 0)");
          ctx.fillStyle = screenGlow;
          ctx.beginPath();
          ctx.arc(gx, gy, 26 * scale, 0, Math.PI * 2);
          ctx.fill();
        }
        const benchImg = atlas.get(ATLAS.bench(hue, screen, screenFrame));
        drawPixel(benchImg, bench.seat.x - 20, bench.seat.y - 16);
      });

      // 10. Worker Octlings (smooth spring-interpolated movement + harmonic underwater bob)
      const selectedId = stateNow.ui.selectedWorkerId;
      const lerpAlpha = 1 - Math.exp(-dt * 10);
      for (const worker of activeWorkers) {
        const prev = smoothPos.get(worker.id);
        const nextX = prev ? prev.x + (worker.x - prev.x) * lerpAlpha : worker.x;
        const nextY = prev ? prev.y + (worker.y - prev.y) * lerpAlpha : worker.y;
        smoothPos.set(worker.id, { x: nextX, y: nextY });

        const pose = poseForWorker(worker);
        const pace = pose === "swim" ? 110 : 220;
        const frames = POSE_FRAMES[pose];
        const frame = Math.floor(nowMs / pace) % frames;
        const bodyImg = atlas.get(ATLAS.octling(worker.hueSlot, pose, frame));
        const accImg = atlas.get(ATLAS.accessory(ROLE_ACCESSORY_KEYS[worker.role]));
        const nudge = motionOffset(worker, false);
        const floatY = Math.sin(nowMs * 0.0034 + worker.hueSlot * 1.35) * 1.45;
        const wx = nextX - 16 + nudge.dx;
        const wy = nextY - 16 + nudge.dy + floatY;

        ctx.save();
        if (worker.sleepingZ) ctx.globalAlpha = 0.72;

        // Smooth glowing selection/hover halo ring beneath octling
        if (worker.id === selectedId || worker.id === hovered) {
          const ringPulse = 0.65 + 0.35 * Math.sin(nowMs * 0.006);
          const cx = ox + (wx + bodyImg.width / 2) * scale;
          const cy = oy + (wy + bodyImg.height / 2 + 2) * scale;
          ctx.strokeStyle = worker.id === selectedId ? `rgba(34, 211, 238, ${String(ringPulse)})` : "rgba(148, 163, 184, 0.75)";
          ctx.lineWidth = Math.max(2, 1.4 * scale);
          ctx.beginPath();
          ctx.ellipse(cx, cy + 7 * scale, 18 * scale, 6.5 * scale, 0, 0, Math.PI * 2);
          ctx.stroke();
        }

        drawPixel(bodyImg, wx, wy);
        drawPixel(accImg, wx + 10, wy + 2);
        if (worker.phase === "waiting" || worker.phase === "error") {
          drawPixel(atlas.get(ATLAS.sweat()), wx + 23, wy + 5);
        }
        if (worker.sleepingZ) {
          drawPixel(getPixelLabel("z"), wx + 20, wy - 6);
        }
        ctx.restore();
      }

      // 11. Render glowing Bezier data packets + trails (silky 60fps)
      ctx.save();
      ctx.imageSmoothingEnabled = true;
      for (let i = pulses.length - 1; i >= 0; i -= 1) {
        const p = pulses[i]!;
        p.t += p.speed * dt;
        if (p.t >= 1) {
          bottleRipple = 1;
          pulses.splice(i, 1);
          continue;
        }
        const evalPos = (u: number): { x: number; y: number } => {
          const inv = 1 - u;
          return {
            x: inv * inv * p.fromX + 2 * inv * u * p.ctrlX + u * u * p.toX,
            y: inv * inv * p.fromY + 2 * inv * u * p.ctrlY + u * u * p.toY,
          };
        };
        const head = evalPos(p.t);
        // Luminous comet tail
        for (let s = 1; s <= 4; s += 1) {
          const u = Math.max(0, p.t - s * 0.032);
          const tail = evalPos(u);
          ctx.globalAlpha = (1 - s / 5) * 0.42;
          ctx.fillStyle = p.color;
          ctx.beginPath();
          ctx.arc(tail.x, tail.y, p.radius * (1 - s * 0.14), 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.globalAlpha = 0.95;
        ctx.fillStyle = "#ffffff";
        ctx.beginPath();
        ctx.arc(head.x, head.y, p.radius * 0.85, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 0.45;
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(head.x, head.y, p.radius * 2.1, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();

      // 12. Director particle effects (sparkles, confetti, inks, envelopes)
      const drawAlphaPixel = (img: HTMLCanvasElement, x: number, y: number, alpha: number): void => {
        ctx.save();
        ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
        drawPixel(img, x - img.width / 2, y - img.height / 2);
        ctx.restore();
      };
      for (const p of snap.sparkles) {
        drawAlphaPixel(atlas.get(ATLAS.sparkle(Math.min(2, Math.floor(p.progress * 3)))), p.x, p.y, 1 - p.progress * 0.8);
      }
      snap.confetti.forEach((p, idx) => {
        drawAlphaPixel(atlas.get(ATLAS.confetti(CONFETTI_COLORS[idx % CONFETTI_COLORS.length] ?? C.gold)), p.x, p.y, 1 - p.progress * 0.7);
      });
      for (const p of snap.inks) {
        drawAlphaPixel(atlas.get(ATLAS.ink(Math.min(4, Math.floor(p.progress * 5)))), p.x, p.y, 1 - p.progress * 0.8);
      }
      for (const env of snap.envelopes) {
        const img =
          env.stage === "orb" || env.stage === "return"
            ? atlas.get(ATLAS.orb())
            : atlas.get(ATLAS.envFold(Math.min(ENVELOPE_FOLD_STAGES - 1, 3)));
        drawPixel(img, env.x - img.width / 2, env.y - img.height / 2);
      }

      // 13. Full-viewport rising underwater bubbles (smooth sub-pixel 60fps!)
      ctx.save();
      ctx.imageSmoothingEnabled = true;
      for (const b of bubbles) {
        b.y -= b.speed * dt;
        if (b.y < -0.04) {
          b.y = 1.04;
          b.x = rng();
        }
        const bx = b.x * viewW + Math.sin(nowMs * 0.001 * b.wobbleFreq + b.phase) * b.wobbleAmp;
        const by = b.y * viewH;
        ctx.strokeStyle = `rgba(186, 230, 253, ${String(b.alpha)})`;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(bx, by, b.r, 0, Math.PI * 2);
        ctx.stroke();
        ctx.fillStyle = `rgba(224, 242, 254, ${String(b.alpha * 0.8)})`;
        ctx.beginPath();
        ctx.arc(bx - b.r * 0.32, by - b.r * 0.32, Math.max(0.7, b.r * 0.28), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();

      // 14. CRISP HiDPI ON-CANVAS INFORMATION OVERLAYS (readable agent tags, speech cards, bottle & table HUD)
      ctx.save();
      ctx.imageSmoothingEnabled = true;
      ctx.textBaseline = "middle";

      // 14a. Desk nameplates under every occupied desk
      for (const worker of activeWorkers) {
        const sp = smoothPos.get(worker.id) ?? { x: worker.x, y: worker.y };
        const modelWorker = stateNow.model.workers[worker.id];
        const displayName = titleCaseHandle(modelWorker?.handle ?? worker.id);
        const isHighlighted = worker.id === selectedId || worker.id === hovered;
        const cx = ox + sp.x * scale;
        const plateY = oy + (sp.y + 18) * scale;
        ctx.font = `600 ${String(Math.max(10.5, Math.min(12.5, 7.6 * scale)))}px "Segoe UI", system-ui, sans-serif`;
        const textW = ctx.measureText(displayName).width;
        const padX = 8;
        const dotSpace = 12;
        const pillW = textW + padX * 2 + dotSpace;
        const pillH = Math.max(19, Math.min(23, 13.5 * scale));
        const px = Math.max(6, Math.min(viewW - pillW - 6, cx - pillW / 2));
        const py = Math.max(6, Math.min(viewH - pillH - 6, plateY));

        drawRoundedRect(ctx, px, py, pillW, pillH, 999);
        ctx.fillStyle = isHighlighted ? "rgba(14, 34, 58, 0.94)" : "rgba(8, 16, 32, 0.84)";
        ctx.fill();
        ctx.strokeStyle = isHighlighted ? "rgba(34, 211, 238, 0.78)" : "rgba(148, 163, 184, 0.25)";
        ctx.lineWidth = isHighlighted ? 1.4 : 1;
        ctx.stroke();

        ctx.fillStyle = statusDotColor(worker.phase);
        ctx.beginPath();
        ctx.arc(px + 9, py + pillH / 2, 3.3, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = isHighlighted ? "#ffffff" : "#e2e8f0";
        ctx.fillText(displayName, px + 17, py + pillH / 2 + 0.5);
      }

      // 14b. Crisp HiDPI Speech Callouts above active / hovered / selected octlings
      const bubbleByWorker = new Map<string, SceneBubble>();
      for (const req of snap.bubbleRequests) {
        bubbleByWorker.set(req.id, req);
        const stripped = req.id.replace(/^(?:worker|w)[:_-]/, "");
        if (stripped !== req.id) bubbleByWorker.set(stripped, req);
      }
      const activeAgentLower = (currentMeta?.activeAgentName ?? "").toLowerCase();
      for (const worker of activeWorkers) {
        const modelWorker = stateNow.model.workers[worker.id];
        const req = bubbleByWorker.get(worker.id);
        const isCurrentStep =
          activeAgentLower.length > 0 &&
          ((modelWorker?.handle ?? "").toLowerCase() === activeAgentLower ||
            titleCaseHandle(modelWorker?.handle ?? "").toLowerCase() === activeAgentLower);
        const isExpanded = worker.id === selectedId || worker.id === hovered || isCurrentStep;
        const verb = modelWorker?.lastAction?.verb ?? (req?.text.split(" ")[0] ?? "Work");
        const obj = modelWorker?.lastAction?.object ?? req?.text ?? "";
        if (!obj && !isExpanded) continue;

        const sp = smoothPos.get(worker.id) ?? { x: worker.x, y: worker.y };
        const cx = ox + sp.x * scale;
        const topY = oy + (sp.y - 22) * scale;

        const labelText = isExpanded
          ? truncateText(isCurrentStep && currentMeta?.activeAction ? currentMeta.activeAction : obj, 34)
          : truncateText(obj, 18);
        const verbTag = verb.toUpperCase().slice(0, 6);

        const fontSize = Math.max(10, Math.min(12, 7.2 * scale));
        ctx.font = `700 ${String(fontSize - 1)}px "Segoe UI", system-ui, sans-serif`;
        const verbW = ctx.measureText(verbTag).width + 10;
        ctx.font = `500 ${String(fontSize)}px "Segoe UI", system-ui, sans-serif`;
        const bodyW = ctx.measureText(labelText).width;
        const cardW = verbW + bodyW + 18;
        const cardH = Math.max(22, Math.min(26, 15.5 * scale));
        const bx = Math.max(8, Math.min(viewW - cardW - 8, cx - cardW / 2));
        const by = Math.max(8, topY - cardH);

        drawRoundedRect(ctx, bx, by, cardW, cardH, 7);
        ctx.fillStyle = isExpanded ? "rgba(11, 22, 42, 0.94)" : "rgba(9, 17, 32, 0.80)";
        ctx.fill();
        ctx.strokeStyle = isExpanded ? "rgba(34, 211, 238, 0.62)" : "rgba(148, 163, 184, 0.22)";
        ctx.lineWidth = isExpanded ? 1.3 : 1;
        ctx.stroke();

        // Pointer triangle
        const tipX = Math.max(bx + 10, Math.min(bx + cardW - 10, cx));
        ctx.beginPath();
        ctx.moveTo(tipX - 5, by + cardH);
        ctx.lineTo(tipX + 5, by + cardH);
        ctx.lineTo(tipX, by + cardH + 5);
        ctx.closePath();
        ctx.fillStyle = isExpanded ? "rgba(11, 22, 42, 0.94)" : "rgba(9, 17, 32, 0.80)";
        ctx.fill();

        // Verb pill inside card
        const vColor = verbColor(verb);
        drawRoundedRect(ctx, bx + 5, by + 4, verbW, cardH - 8, 4);
        ctx.fillStyle = `${vColor}24`;
        ctx.fill();
        ctx.font = `700 ${String(fontSize - 1.5)}px "Segoe UI", system-ui, sans-serif`;
        ctx.fillStyle = vColor;
        ctx.fillText(verbTag, bx + 10, by + cardH / 2 + 0.5);

        // Action text
        ctx.font = `500 ${String(fontSize)}px "Segoe UI", system-ui, sans-serif`;
        ctx.fillStyle = isExpanded ? "#f8fafc" : "#cbd5e1";
        ctx.fillText(labelText, bx + 10 + verbW, by + cardH / 2 + 0.5);
      }

      // 14c. Knowledge Bottle live fill badge (exact target fill so it matches the sidebar & footer)
      const bottlePct = Math.round((stateNow.model.context?.fill ?? smoothFill) * 100);
      const bottleText = `Bottle ${String(bottlePct)}% · ${String(currentMeta?.contextCount ?? stateNow.model.context?.items.length ?? 0)} docs`;
      ctx.font = `600 11px "Segoe UI", system-ui, sans-serif`;
      const btW = ctx.measureText(bottleText).width + 16;
      const btX = Math.max(8, Math.min(viewW - btW - 8, bottleCx - btW / 2));
      const btY = Math.max(8, oy + (BOTTLE_SPRITE.y - 16) * scale);
      drawRoundedRect(ctx, btX, btY, btW, 20, 999);
      ctx.fillStyle = "rgba(8, 22, 40, 0.88)";
      ctx.fill();
      ctx.strokeStyle = "rgba(34, 211, 238, 0.42)";
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = "#67e8f9";
      ctx.fillText(bottleText, btX + 8, btY + 10.5);

      // 14d. Inko Coral Table Live Ribbon
      if (currentMeta) {
        const ribbonText = `${currentMeta.activeStage.toUpperCase()} · Step ${String(currentMeta.stepIndex + 1)}/${String(Math.max(1, currentMeta.totalSteps))} · ${currentMeta.activeAgentName} (${currentMeta.activeModel})`;
        ctx.font = `600 11px "Segoe UI", system-ui, sans-serif`;
        const rw = Math.min(viewW - 24, ctx.measureText(ribbonText).width + 24);
        const rx = tableCx - rw / 2;
        const ry = oy + (TABLE.y + 52) * scale;
        drawRoundedRect(ctx, rx, ry, rw, 22, 999);
        ctx.fillStyle = "rgba(7, 15, 29, 0.9)";
        ctx.fill();
        ctx.strokeStyle = "rgba(129, 140, 248, 0.42)";
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.fillStyle = "#e0e7ff";
        ctx.fillText(truncateText(ribbonText, 64), rx + 12, ry + 11.5);
      }

      ctx.restore();
      ctx.restore();

      rafId = requestAnimationFrame(renderFrame);
    };

    const stagePoint = (event: MouseEvent): { x: number; y: number } | null => {
      const rect = canvas.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return null;
      const lx = event.clientX - rect.left;
      const ly = event.clientY - rect.top;
      return {
        x: Math.floor((lx - ox) / scale),
        y: Math.floor((ly - oy) / scale),
      };
    };

    const onPointerMove = (event: MouseEvent): void => {
      const pt = stagePoint(event);
      if (!pt) return;
      const hit = hitTest(director.snapshot(), pt);
      const next = hit.kind === "worker" ? hit.id : hit.kind === "bench" ? hit.workerId : null;
      if (next !== hovered) {
        hovered = next;
        director.setHoveredWorker(hovered);
        store.dispatch({ type: "setHoveredWorker", workerId: hovered });
      }
      canvas.style.cursor = hit.kind === "empty" ? "default" : "pointer";
    };

    const onClick = (event: MouseEvent): void => {
      const pt = stagePoint(event);
      if (!pt) return;
      const hit = hitTest(director.snapshot(), pt);
      if (hit.kind === "worker") store.dispatch({ type: "select", workerId: hit.id });
      else if (hit.kind === "bench" && hit.workerId) store.dispatch({ type: "select", workerId: hit.workerId });
      else if (hit.kind === "head") callbacksRef.current.onOpenCoordinator?.();
      else if (hit.kind === "bottle") callbacksRef.current.onOpenContext?.();
      else store.dispatch({ type: "select", workerId: null });
    };

    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(fit) : null;
    ro?.observe(host);
    canvas.addEventListener("pointermove", onPointerMove);
    canvas.addEventListener("click", onClick);

    fit();
    syncStore();
    const unsub = store.subscribe(syncStore);
    rafId = requestAnimationFrame(renderFrame);

    return () => {
      cancelAnimationFrame(rafId);
      unsub();
      ro?.disconnect();
      canvas.removeEventListener("pointermove", onPointerMove);
      canvas.removeEventListener("click", onClick);
      labelCache.clear();
    };
  }, [store]);

  return (
    <div
      ref={hostRef}
      data-testid="ef-reef-stage-2d"
      style={{
        width: "100%",
        height: "100%",
        position: "relative",
        background: "#071326",
        overflow: "hidden",
      }}
    >
      <canvas
        ref={canvasRef}
        style={{ display: "block", width: "100%", height: "100%" }}
      />
    </div>
  );
}
