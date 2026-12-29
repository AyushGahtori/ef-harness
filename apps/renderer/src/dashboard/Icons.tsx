import { useMemo } from "react";
import { OCTOPUS_CROWN, OCTOPUS_EYE, octopusSprite, type OctopusVariant } from "../swarm/panel/common/pixelOctopus.js";

interface IconProps {
  readonly size?: number;
  readonly className?: string;
}

/** Crisp pixel-art Inko octopus icon driven by the Reef's own sprite generator. */
export function OctopusBadge({
  color = "#2bb3a3",
  seed = "inko-lead",
  variant = "head",
  size = 18,
  className,
}: {
  readonly color?: string;
  readonly seed?: string;
  readonly variant?: OctopusVariant;
  readonly size?: number;
  readonly className?: string;
}) {
  const sprite = useMemo(() => octopusSprite(seed, variant), [seed, variant]);
  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${String(sprite.width)} ${String(sprite.height)}`}
      shapeRendering="crispEdges"
      className={className}
      aria-hidden="true"
    >
      {sprite.cells.map((cell, index) => (
        <rect
          key={index}
          x={cell.x}
          y={cell.y}
          width="1"
          height="1"
          fill={cell.kind === "eye" ? OCTOPUS_EYE : cell.kind === "crown" ? OCTOPUS_CROWN : color}
        />
      ))}
    </svg>
  );
}

const svgProps = (size: number, className?: string) => ({
  width: size,
  height: size,
  viewBox: "0 0 20 20",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.7,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
  className,
  "aria-hidden": true as const,
});

export function NowIcon({ size = 15, className }: IconProps) {
  return (
    <svg {...svgProps(size, className)}>
      <circle cx="10" cy="10" r="7" />
      <path d="M10 6v4l2.7 1.8" />
    </svg>
  );
}

export function PlanIcon({ size = 15, className }: IconProps) {
  return (
    <svg {...svgProps(size, className)}>
      <rect x="3.5" y="3" width="13" height="14" rx="2.2" />
      <path d="M7 7.5h6M7 10.8h6M7 14h3.5" />
    </svg>
  );
}

export function BuildIcon({ size = 15, className }: IconProps) {
  return (
    <svg {...svgProps(size, className)}>
      <rect x="3" y="3.5" width="5.5" height="5.5" rx="1.4" />
      <rect x="11.5" y="3.5" width="5.5" height="5.5" rx="1.4" />
      <rect x="3" y="11.5" width="5.5" height="5.5" rx="1.4" />
      <path d="M14.25 11.5v5.5M11.5 14.25h5.5" />
    </svg>
  );
}

export function ResultIcon({ size = 15, className }: IconProps) {
  return (
    <svg {...svgProps(size, className)}>
      <rect x="2.8" y="3.5" width="14.4" height="10.5" rx="2" />
      <path d="M7 17h6M10 14v3M7.8 8.8l1.6 1.6 3.1-3.4" />
    </svg>
  );
}

export function SystemIcon({ size = 15, className }: IconProps) {
  return (
    <svg {...svgProps(size, className)}>
      <path d="M4 6h12M4 10h12M4 14h12" />
      <circle cx="7.5" cy="6" r="1.6" fill="currentColor" stroke="none" />
      <circle cx="12.5" cy="10" r="1.6" fill="currentColor" stroke="none" />
      <circle cx="8.5" cy="14" r="1.6" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function CanvasIcon({ size = 16, className }: IconProps) {
  return (
    <svg {...svgProps(size, className)}>
      <rect x="2.5" y="3" width="5.5" height="4.5" rx="1.2" />
      <rect x="12" y="3" width="5.5" height="4.5" rx="1.2" />
      <rect x="7.25" y="12.5" width="5.5" height="4.5" rx="1.2" />
      <path d="M8 5.25h4M5.25 7.5v2.5h9.5V7.5M10 10v2.5" />
    </svg>
  );
}

export function BoardIcon({ size = 16, className }: IconProps) {
  return (
    <svg {...svgProps(size, className)}>
      <rect x="3" y="3.5" width="3.8" height="13" rx="1.1" />
      <rect x="8.1" y="3.5" width="3.8" height="9" rx="1.1" />
      <rect x="13.2" y="3.5" width="3.8" height="11" rx="1.1" />
    </svg>
  );
}

export function OfficeIcon({ size = 16, className }: IconProps) {
  return (
    <svg {...svgProps(size, className)}>
      <rect x="3" y="3" width="14" height="14" rx="2" />
      <path d="M3 10h14M10 3v14" />
    </svg>
  );
}

export function ConnectionsIcon({ size = 16, className }: IconProps) {
  return (
    <svg {...svgProps(size, className)}>
      <path d="M7.5 12.5l5-5" />
      <path d="M10.8 6.2l1.6-1.6a2.6 2.6 0 0 1 3.7 3.7l-1.6 1.6" />
      <path d="M9.2 13.8l-1.6 1.6a2.6 2.6 0 1 1-3.7-3.7l1.6-1.6" />
    </svg>
  );
}

export function ArrowRightIcon({ size = 14, className }: IconProps) {
  return (
    <svg {...svgProps(size, className)}>
      <path d="M4.5 10h11M11 5.5L15.5 10 11 14.5" />
    </svg>
  );
}

export function CheckMarkIcon({ size = 13, className }: IconProps) {
  return (
    <svg {...svgProps(size, className)}>
      <path d="M4.5 10.3l3.6 3.5L15.5 6.2" strokeWidth="2.1" />
    </svg>
  );
}

export function FolderGridIcon({ size = 14, className }: IconProps) {
  return (
    <svg {...svgProps(size, className)}>
      <rect x="3" y="3" width="5.5" height="5.5" rx="1.2" />
      <rect x="11.5" y="3" width="5.5" height="5.5" rx="1.2" />
      <rect x="3" y="11.5" width="5.5" height="5.5" rx="1.2" />
      <rect x="11.5" y="11.5" width="5.5" height="5.5" rx="1.2" />
    </svg>
  );
}
