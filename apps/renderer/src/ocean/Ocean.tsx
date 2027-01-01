import { useEffect, useId, useState, type CSSProperties, type ReactNode } from "react";
import type { AccessoryKey } from "../swarm/reef/atlas/octling.js";
import type { SignName } from "../swarm/reef/atlas/props.js";
import { creatureArt, CREATURE_PX, FLOOR_ROWS, floorArt, kelpArt, signArt, snoreArt, type CreatureMood, type PixelArt } from "./art.js";

export type { CreatureMood };

/** Sky blue: the sleeping worker of the empty pages. */
const SKY = 8;

interface PixelProps {
  readonly art: PixelArt;
  readonly width: number;
  readonly className?: string;
}

/** Always decoration: the words beside it carry the meaning. */
export function Pixels({ art, width, className }: PixelProps) {
  return (
    <svg
      className={className ? `ef-pixels ${className}` : "ef-pixels"}
      width={width}
      height={(width * art.height) / art.width}
      viewBox={`0 0 ${String(art.width)} ${String(art.height)}`}
      shapeRendering="crispEdges"
      aria-hidden="true"
      focusable="false"
    >
      {art.paths.map((path) => (
        <path key={path.fill} d={path.d} fill={path.fill} />
      ))}
    </svg>
  );
}

/** The Reef's state sign: waiting = needs you, failed, blocked, done, checking. */
export function Sign({ name, size = 13 }: { readonly name: SignName; readonly size?: number }) {
  return (
    <span className="ef-sign" data-sign={name}>
      <Pixels art={signArt(name)} width={size} />
    </span>
  );
}

interface CreatureProps {
  readonly mood: CreatureMood;
  readonly hue?: number;
  /** Width in CSS pixels. Multiples of 36 keep every art pixel the same size. */
  readonly size?: number;
  readonly hat?: AccessoryKey;
  readonly sign?: SignName;
}

export function Creature({ mood, hue = SKY, size = 72, hat, sign }: CreatureProps) {
  const scale = size / CREATURE_PX.w;
  return (
    <span className="ef-creature" data-mood={mood} style={{ width: size }} aria-hidden="true">
      <span className="ef-creature-body">
        <Pixels art={creatureArt(mood, hue, hat)} width={size} />
      </span>
      {mood === "asleep" ? <Pixels art={snoreArt()} width={Math.round(snoreArt().width * Math.max(1, scale * 0.75))} className="ef-snore" /> : null}
      {sign ? (
        <span className="ef-creature-sign">
          <Sign name={sign} size={Math.round(13 * Math.max(1, Math.floor(scale)))} />
        </span>
      ) : null}
    </span>
  );
}

interface EmptyPageProps {
  readonly title: ReactNode;
  readonly line?: ReactNode;
  readonly action?: ReactNode;
  readonly compact?: boolean;
}

/** A sleeping worker and one short line, where a page has nothing to show yet. */
export function EmptyPage({ title, line, action, compact = false }: EmptyPageProps) {
  return (
    <div className="ef-empty-page" data-compact={compact || undefined}>
      <Creature mood="asleep" size={compact ? 72 : 180} />
      <div className="ef-empty-title">{title}</div>
      {line ? <div className="ef-empty-line">{line}</div> : null}
      {action ? <div className="ef-empty-action">{action}</div> : null}
    </div>
  );
}

/** A repeating strip of sea floor between the two corners of the Reef's scenery. */
function Floor({ scale }: { readonly scale: number }) {
  const id = useId();
  const middle = floorArt("middle");
  const left = floorArt("left");
  const right = floorArt("right");
  const height = FLOOR_ROWS * scale;
  return (
    <div className="ef-reef-floor" style={{ height }}>
      <svg width="100%" height={height} shapeRendering="crispEdges">
        <pattern id={id} width={middle.width * scale} height={height} patternUnits="userSpaceOnUse">
          <g transform={`scale(${String(scale)})`}>
            {middle.paths.map((path) => (
              <path key={path.fill} d={path.d} fill={path.fill} />
            ))}
          </g>
        </pattern>
        <rect width="100%" height={height} fill={`url(#${id})`} />
      </svg>
      <Pixels art={left} width={left.width * scale} className="ef-reef-left" />
      <Pixels art={right} width={right.width * scale} className="ef-reef-right" />
    </div>
  );
}

const KELP = [
  { layer: 0, frame: 0, side: "left", at: 6 },
  { layer: 1, frame: 2, side: "right", at: 4 },
  { layer: 2, frame: 1, side: "right", at: 44 },
] as const;

const BUBBLES = [
  { left: "4%", size: 9, delay: 0 },
  { left: "11%", size: 6, delay: 7 },
  { left: "88%", size: 11, delay: 3 },
  { left: "93%", size: 7, delay: 11 },
  { left: "79%", size: 5, delay: 5 },
] as const;

/** Kelp, coral, sand and a few bubbles along the bottom, behind the page. It never takes a click. */
export function ReefEdge() {
  return (
    <div className="ef-reef-edge" aria-hidden="true">
      {KELP.map((kelp) => (
        <span key={kelp.at + kelp.side} className="ef-reef-kelp" style={{ [kelp.side]: kelp.at }}>
          <Pixels art={kelpArt(kelp.layer, kelp.frame)} width={48} />
        </span>
      ))}
      {BUBBLES.map((bubble) => (
        <i
          key={bubble.left}
          className="ef-bubble"
          style={{ left: bubble.left, width: bubble.size, height: bubble.size, animationDelay: `${String(bubble.delay)}s` } as CSSProperties}
        />
      ))}
      <Floor scale={3} />
    </div>
  );
}

/** True while the window is hidden, so the pages can stop their animations. */
export function usePageHidden(): boolean {
  const [hidden, setHidden] = useState(false);
  useEffect(() => {
    const read = () => setHidden(document.visibilityState === "hidden");
    read();
    document.addEventListener("visibilitychange", read);
    return () => document.removeEventListener("visibilitychange", read);
  }, []);
  return hidden;
}
