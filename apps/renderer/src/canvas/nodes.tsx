import { memo } from "react";
import { Handle, Position, type Node, type NodeProps } from "@xyflow/react";
import type { SemanticZoomLevel, TaskRuntimeBadge } from "./graph/types.js";
import type { AccentTone, CanvasCategoryId } from "./categories.js";
import {
  IconCube,
  IconDatabase,
  IconDiagram,
  IconEvent,
  IconFeature,
  IconMore,
  IconPage,
  IconQuestion,
  IconSeam,
  IconShield,
  IconUserAction,
  IconWarning,
  IconWrench,
} from "./icons.js";

export interface DesignCardData extends Record<string, unknown> {
  readonly nodeId: string;
  readonly rawId: string;
  readonly title: string;
  readonly subtitle: string;
  readonly category: CanvasCategoryId;
  readonly chipLabel: string;
  readonly accent: AccentTone;
  readonly dimmed: boolean;
  readonly highlighted: boolean;
  readonly selected: boolean;
  readonly conflict: boolean;
  readonly openDecision: boolean;
  readonly delegated: boolean;
  readonly taskBadge: TaskRuntimeBadge | null;
  readonly semanticLevel: SemanticZoomLevel;
  readonly compact?: boolean;
}

export interface GroupContainerData extends Record<string, unknown> {
  readonly title: string;
  readonly accent: AccentTone;
  readonly count: number;
}

export interface DiagramThumbData extends Record<string, unknown> {
  readonly nodeId: string;
  readonly title: string;
  readonly subtitle: string;
  readonly diagramKind: "context" | "data_flow" | "other";
  readonly onOpenDiagram?: (nodeId: string) => void;
}

export interface ContextLargeData extends Record<string, unknown> {
  readonly nodeId: string;
  readonly rawId: string;
  readonly title: string;
  readonly subtitle: string;
  readonly accent: AccentTone;
  readonly items: readonly string[];
  readonly selected?: boolean;
}

export type DesignCardFlowNode = Node<DesignCardData, "designCard">;
export type GroupContainerFlowNode = Node<GroupContainerData, "groupContainer">;
export type DiagramThumbFlowNode = Node<DiagramThumbData, "diagramThumb">;
export type ContextLargeFlowNode = Node<ContextLargeData, "contextLarge">;

export type CanvasFlowNode =
  | DesignCardFlowNode
  | GroupContainerFlowNode
  | DiagramThumbFlowNode
  | ContextLargeFlowNode;

export function CategoryIcon({ category, size = 15 }: { category: CanvasCategoryId; size?: number }) {
  switch (category) {
    case "features":
      return <IconFeature size={size} />;
    case "building_blocks":
      return <IconCube size={size} />;
    case "stored_data":
      return <IconDatabase size={size} />;
    case "events":
      return <IconEvent size={size} />;
    case "user_actions":
      return <IconUserAction size={size} />;
    case "quality_promises":
      return <IconShield size={size} />;
    case "unsettled_questions":
      return <IconQuestion size={size} />;
    case "pages":
      return <IconPage size={size} />;
    case "seams":
      return <IconSeam size={size} />;
    case "tools":
      return <IconWrench size={size} />;
    default:
      return <IconMore size={size} />;
  }
}

function taskBadgeLabel(badge: TaskRuntimeBadge | null): string | null {
  switch (badge) {
    case "working":
      return "Working";
    case "verifying":
      return "Verifying";
    case "held":
      return "Held";
    case "done":
      return "Done";
    case "queued":
      return "Queued";
    default:
      return null;
  }
}

export const DesignCardNode = memo(function DesignCardNode({ data }: NodeProps<DesignCardFlowNode>) {
  const statusText = taskBadgeLabel(data.taskBadge);
  const tone =
    data.taskBadge === "working" || data.taskBadge === "verifying"
      ? "working"
      : data.taskBadge === "held"
        ? "held"
        : data.taskBadge === "done"
          ? "done"
          : null;

  return (
    <div
      className="ef-card-node"
      data-node-id={data.nodeId}
      data-category={data.category}
      data-accent={data.accent}
      data-dimmed={String(data.dimmed)}
      data-highlighted={String(data.highlighted)}
      data-selected={String(data.selected)}
      data-conflict={String(data.conflict)}
      title={`${data.title} (${data.rawId})`}
    >
      {data.selected ? (
        <>
          <span className="ef-card-bracket tl" aria-hidden="true" />
          <span className="ef-card-bracket tr" aria-hidden="true" />
          <span className="ef-card-bracket bl" aria-hidden="true" />
          <span className="ef-card-bracket br" aria-hidden="true" />
        </>
      ) : null}

      <Handle type="target" position={Position.Left} />
      <div className="ef-card-top">
        <span className="ef-card-icon">
          <CategoryIcon category={data.category} size={15} />
        </span>
        <div className="ef-card-body">
          {data.selected ? <span className="ef-card-kind-chip">[{data.chipLabel}]</span> : null}
          <div className="ef-card-title">{data.title}</div>
          <div className="ef-card-subtitle">
            <span>{data.subtitle}</span>
            {data.conflict ? (
              <span className="ef-card-badge" data-tone="conflict">
                <IconWarning size={10} /> Conflict
              </span>
            ) : data.openDecision ? (
              <span className="ef-card-badge" data-tone="open">
                Open
              </span>
            ) : data.delegated ? (
              <span className="ef-card-badge" data-tone="delegated">
                Delegated
              </span>
            ) : null}
          </div>
        </div>
      </div>

      {data.selected || statusText ? (
        <div className="ef-card-meta-line">
          <span>Level {data.semanticLevel}</span>
          {statusText && tone ? (
            <span className="ef-card-badge" data-tone={tone}>
              {statusText}
            </span>
          ) : (
            <span>{data.selected ? "Ready" : ""}</span>
          )}
        </div>
      ) : null}
      <Handle type="source" position={Position.Right} />
    </div>
  );
});

export const GroupContainerNode = memo(function GroupContainerNode({ data }: NodeProps<GroupContainerFlowNode>) {
  return (
    <div className="ef-group-node" data-accent={data.accent}>
      <div className="ef-group-header">
        <span>{data.title}</span>
        <span>{data.count}</span>
      </div>
    </div>
  );
});

export const DiagramThumbNode = memo(function DiagramThumbNode({ data }: NodeProps<DiagramThumbFlowNode>) {
  return (
    <div
      className="ef-diagram-thumb"
      role="button"
      tabIndex={0}
      data-diagram-thumb={data.nodeId}
      title={`Open ${data.title} (${data.nodeId})`}
      onClick={(event) => {
        event.stopPropagation();
        data.onOpenDiagram?.(data.nodeId);
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          event.stopPropagation();
          data.onOpenDiagram?.(data.nodeId);
        }
      }}
    >
      <div className="ef-card-top">
        <span className="ef-card-icon">
          <IconDiagram size={15} />
        </span>
        <div className="ef-card-body">
          <div className="ef-card-title">{data.title}</div>
          <div className="ef-card-subtitle">{data.subtitle}</div>
        </div>
      </div>
      <div className="ef-diagram-thumb-preview" aria-hidden="true">
        <IconDiagram size={20} />
        <span style={{ fontSize: "11px", fontWeight: 600 }}>Open interactive map</span>
      </div>
    </div>
  );
});

export const ContextLargeNode = memo(function ContextLargeNode({ data }: NodeProps<ContextLargeFlowNode>) {
  return (
    <div
      className="ef-context-node"
      data-node-id={data.nodeId}
      data-accent={data.accent}
      data-selected={String(Boolean(data.selected))}
      title={`${data.title} (${data.rawId})`}
    >
      <Handle type="target" position={Position.Left} />
      <div className="ef-card-top">
        <span className="ef-card-icon">
          <IconCube size={16} />
        </span>
        <div className="ef-card-body">
          <div className="ef-card-title">{data.title}</div>
          <div className="ef-card-subtitle">{data.subtitle}</div>
        </div>
      </div>
      {data.items.length > 0 ? (
        <ul className="ef-context-items">
          {data.items.slice(0, 6).map((item, idx) => (
            <li key={`${data.nodeId}-${String(idx)}`} title={item}>
              • {item}
            </li>
          ))}
        </ul>
      ) : null}
      <Handle type="source" position={Position.Right} />
    </div>
  );
});

export const CANVAS_NODE_TYPES = {
  designCard: DesignCardNode,
  groupContainer: GroupContainerNode,
  diagramThumb: DiagramThumbNode,
  contextLarge: ContextLargeNode,
} as const;
