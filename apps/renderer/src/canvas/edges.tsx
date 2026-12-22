import { memo } from "react";
import {
  BaseEdge,
  EdgeLabelRenderer,
  getBezierPath,
  type Edge,
  type EdgeProps,
} from "@xyflow/react";
import { IconWarning } from "./icons.js";

export interface DesignEdgeData extends Record<string, unknown> {
  readonly label?: string;
  readonly tone?: "default" | "purple" | "teal" | "blue" | "amber" | "conflict" | "open";
  readonly dimmed?: boolean;
  readonly hideLabel?: boolean;
}

export type DesignFlowEdge = Edge<DesignEdgeData, "designEdge">;

function strokeForTone(tone: DesignEdgeData["tone"]): string {
  switch (tone) {
    case "conflict":
      return "var(--ef-red)";
    case "open":
    case "amber":
      return "var(--ef-amber)";
    case "teal":
      return "var(--ef-teal)";
    case "blue":
      return "var(--ef-blue)";
    case "purple":
      return "var(--ef-purple)";
    default:
      return "var(--ef-border-strong)";
  }
}

export const DesignEdge = memo(function DesignEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  markerEnd,
  data,
}: EdgeProps<DesignFlowEdge>) {
  const [edgePath, labelX, labelY] = getBezierPath({
    sourceX,
    sourceY,
    sourcePosition,
    targetX,
    targetY,
    targetPosition,
  });

  const tone = data?.tone ?? "default";
  const label = data?.label?.trim() ?? "";
  const dimmed = data?.dimmed === true;
  const hideLabel = data?.hideLabel === true && tone !== "conflict";
  const stroke = strokeForTone(tone);

  return (
    <>
      <BaseEdge
        id={id}
        path={edgePath}
        {...(markerEnd !== undefined ? { markerEnd } : {})}
        style={{
          stroke,
          strokeWidth: tone === "conflict" ? 2.2 : 1.75,
          ...(tone === "conflict" || tone === "open" ? { strokeDasharray: "6 4" } : {}),
          opacity: dimmed ? 0.2 : 0.9,
        }}
      />
      {!hideLabel && (label.length > 0 || tone === "conflict") ? (
        <EdgeLabelRenderer>
          <div
            className="ef-edge-label"
            data-tone={tone}
            style={{
              position: "absolute",
              transform: `translate(-50%, -50%) translate(${String(labelX)}px, ${String(labelY)}px)`,
              opacity: dimmed ? 0.25 : 1,
            }}
          >
            {tone === "conflict" ? (
              <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                <IconWarning size={11} />
                {label || "conflict"}
              </span>
            ) : (
              label
            )}
          </div>
        </EdgeLabelRenderer>
      ) : null}
    </>
  );
});

export const CANVAS_EDGE_TYPES = {
  designEdge: DesignEdge,
} as const;
