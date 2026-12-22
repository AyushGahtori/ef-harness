import { useState } from "react";
import type { CanonicalGraphEdge, CanonicalGraphNode } from "./graph/types.js";
import {
  categorySpec,
  classifyNode,
  isConflictNode,
  isDelegatedNode,
  isDiagramNode,
  isOpenDecisionNode,
  nodeFileLocation,
  nodeSubtitle,
  plainNodeTitle,
} from "./categories.js";
import {
  IconChat,
  IconClose,
  IconCode,
  IconEdit,
  IconImpact,
  IconPlus,
  IconSend,
  IconTrash,
} from "./icons.js";

export type InspectorMutationKind = "change" | "add_child" | "remove_defer" | "correct";

export interface NodeInspectorProps {
  readonly node: CanonicalGraphNode;
  readonly allNodes: readonly CanonicalGraphNode[];
  readonly allEdges: readonly CanonicalGraphEdge[];
  readonly askReply: string | null;
  readonly impactResult: { readonly summary: string; readonly impactedIds: readonly string[] } | null;
  readonly busy: boolean;
  readonly onClose: () => void;
  readonly onJumpToNode: (nodeId: string) => void;
  readonly onAsk: (prompt: string) => void;
  readonly onOpenMutation: (kind: InspectorMutationKind) => void;
  readonly onExplainImpact: () => void;
  readonly onViewCode: (filePath: string, line?: number) => void;
}

function readStoredOptions(node: CanonicalGraphNode): readonly string[] {
  const raw = node.fields.options;
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item === "string" && item.trim().length > 0) out.push(item.trim());
    else if (item && typeof item === "object" && typeof (item as { label?: unknown }).label === "string") {
      out.push(String((item as { label: string }).label).trim());
    }
  }
  return out;
}

export function NodeInspector({
  node,
  allNodes,
  allEdges,
  askReply,
  impactResult,
  busy,
  onClose,
  onJumpToNode,
  onAsk,
  onOpenMutation,
  onExplainImpact,
  onViewCode,
}: NodeInspectorProps) {
  const [question, setQuestion] = useState("");
  const cat = classifyNode(node);
  const spec = categorySpec(cat);
  const title = plainNodeTitle(node);
  const fileLoc = nodeFileLocation(node);
  const nodeMap = new Map(allNodes.map((n) => [n.id, n]));

  // Collect real connected nodes grouped by category
  const neighborIds = new Set<string>();
  for (const edge of allEdges) {
    if (edge.src === node.id && edge.dst !== node.id) neighborIds.add(edge.dst);
    if (edge.dst === node.id && edge.src !== node.id) neighborIds.add(edge.src);
  }
  const neighbors = [...neighborIds]
    .map((id) => nodeMap.get(id))
    .filter((n): n is CanonicalGraphNode => Boolean(n) && !isDiagramNode(n!));

  const storedData = neighbors.filter((n) => classifyNode(n) === "stored_data");
  const events = neighbors.filter((n) => classifyNode(n) === "events");
  const qualityPromises = neighbors.filter((n) => classifyNode(n) === "quality_promises");
  const seams = neighbors.filter((n) => classifyNode(n) === "seams");
  const pagesAndActions = neighbors.filter((n) => {
    const c = classifyNode(n);
    return c === "pages" || c === "user_actions";
  });
  const buildingBlocks = neighbors.filter((n) => classifyNode(n) === "building_blocks");
  const relatedDecisions = neighbors.filter(
    (n) => classifyNode(n) === "unsettled_questions" || isConflictNode(n) || isOpenDecisionNode(n) || isDelegatedNode(n),
  );
  const openDecisions = relatedDecisions.filter((n) => isOpenDecisionNode(n) || isConflictNode(n));
  const resolvedDecisions = relatedDecisions.filter((n) => !isOpenDecisionNode(n) && !isConflictNode(n));
  const storedOptions = readStoredOptions(node);

  const submitQuestion = () => {
    const trimmed = question.trim();
    if (!trimmed) return;
    onAsk(trimmed);
    setQuestion("");
  };

  return (
    <aside
      className="ef-canvas-inspector"
      aria-label={`Inspector for ${title}`}
      data-testid="canvas-node-inspector"
    >
      <div className="ef-inspector-header">
        <div style={{ minWidth: 0 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            <span className="ef-card-kind-chip">[{spec.chipLabel}]</span>
            <span style={{ fontSize: 11.5, color: "var(--ef-muted)" }}>{nodeSubtitle(node)}</span>
            {node.taskBadge ? (
              <span
                className="ef-card-badge"
                data-tone={
                  node.taskBadge === "working" || node.taskBadge === "verifying"
                    ? "working"
                    : node.taskBadge === "held"
                      ? "held"
                      : node.taskBadge === "done"
                        ? "done"
                        : undefined
                }
              >
                {node.taskBadge}
              </span>
            ) : null}
          </div>
          <h2 className="ef-inspector-title" title={node.id}>
            {title}
          </h2>
        </div>
        <button
          type="button"
          className="ef-canvas-icon-btn"
          aria-label="Close inspector"
          onClick={onClose}
        >
          <IconClose size={14} />
        </button>
      </div>

      <div className="ef-inspector-scroll">
        {node.text.trim().length > 0 ? (
          <div className="ef-inspector-section">
            <h3 className="ef-inspector-section-title">Summary</h3>
            <p className="ef-inspector-description">{node.text}</p>
          </div>
        ) : null}

        <div className="ef-inspector-actions" role="group" aria-label="Node actions">
          <button
            type="button"
            className="ef-inspector-btn primary"
            data-action="ask-node"
            disabled={busy}
            onClick={() => onAsk(`Explain ${title} and its current design state.`)}
          >
            <IconChat size={14} />
            Ask EF Harness about this
          </button>
          <button
            type="button"
            className="ef-inspector-btn"
            data-action="change-node"
            disabled={busy}
            onClick={() => onOpenMutation("change")}
          >
            <IconEdit size={14} />
            {cat === "features" ? "Change Feature" : "Change"}
          </button>
          <button
            type="button"
            className="ef-inspector-btn"
            data-action="add-child"
            disabled={busy}
            onClick={() => onOpenMutation("add_child")}
          >
            <IconPlus size={14} />
            Add Child Node
          </button>
          <button
            type="button"
            className="ef-inspector-btn"
            data-action="correct-node"
            disabled={busy}
            onClick={() => onOpenMutation("correct")}
          >
            <IconEdit size={14} />
            Correct
          </button>
          <button
            type="button"
            className="ef-inspector-btn"
            data-action="explain-impact"
            disabled={busy}
            onClick={onExplainImpact}
          >
            <IconImpact size={14} />
            Explain Impact
          </button>
          <button
            type="button"
            className="ef-inspector-btn"
            data-action="view-code"
            disabled={!fileLoc}
            title={fileLoc ? `${fileLoc.filePath}${fileLoc.line ? `:${String(fileLoc.line)}` : ""}` : "Nothing built yet"}
            onClick={() => {
              if (fileLoc) onViewCode(fileLoc.filePath, fileLoc.line);
            }}
          >
            <IconCode size={14} />
            {fileLoc ? "View Code" : "View Code (Nothing built yet)"}
          </button>
          <button
            type="button"
            className="ef-inspector-btn danger"
            data-action="remove-defer"
            disabled={busy}
            onClick={() => onOpenMutation("remove_defer")}
          >
            <IconTrash size={14} />
            Remove / Defer
          </button>
        </div>

        {askReply ? (
          <div className="ef-inspector-response" role="status" data-testid="inspector-ask-reply">
            {askReply}
          </div>
        ) : null}

        {impactResult ? (
          <div className="ef-inspector-section" data-testid="inspector-impact-result">
            <h3 className="ef-inspector-section-title">Impact Analysis</h3>
            <p className="ef-inspector-description">{impactResult.summary}</p>
            {impactResult.impactedIds.length > 0 ? (
              <div className="ef-inspector-chips">
                {impactResult.impactedIds.map((id) => {
                  const target = nodeMap.get(id);
                  const label = target ? plainNodeTitle(target) : id;
                  const tone = target ? categorySpec(classifyNode(target)).pillTone : "purple";
                  return (
                    <button
                      key={id}
                      type="button"
                      className="ef-pill"
                      data-tone={tone}
                      title={id}
                      onClick={() => onJumpToNode(id)}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            ) : null}
          </div>
        ) : null}

        {storedOptions.length > 0 ? (
          <div className="ef-inspector-section">
            <h3 className="ef-inspector-section-title">Stored Options</h3>
            <div className="ef-inspector-chips">
              {storedOptions.map((opt, idx) => (
                <span key={`${node.id}-opt-${String(idx)}`} className="ef-pill" data-tone="amber">
                  {opt}
                </span>
              ))}
            </div>
          </div>
        ) : null}

        {pagesAndActions.length > 0 ? (
          <div className="ef-inspector-section">
            <h3 className="ef-inspector-section-title">Pages &amp; User Actions</h3>
            <div className="ef-inspector-chips">
              {pagesAndActions.map((n) => (
                <button
                  key={n.id}
                  type="button"
                  className="ef-pill"
                  data-tone={classifyNode(n) === "pages" ? "blue" : "amber"}
                  title={n.id}
                  onClick={() => onJumpToNode(n.id)}
                >
                  {plainNodeTitle(n)}
                </button>
              ))}
            </div>
          </div>
        ) : null}

        {buildingBlocks.length > 0 ? (
          <div className="ef-inspector-section">
            <h3 className="ef-inspector-section-title">Building Blocks</h3>
            <div className="ef-inspector-chips">
              {buildingBlocks.map((n) => (
                <button
                  key={n.id}
                  type="button"
                  className="ef-pill"
                  data-tone="teal"
                  title={n.id}
                  onClick={() => onJumpToNode(n.id)}
                >
                  {plainNodeTitle(n)}
                </button>
              ))}
            </div>
          </div>
        ) : null}

        {storedData.length > 0 ? (
          <div className="ef-inspector-section">
            <h3 className="ef-inspector-section-title">Stored Data</h3>
            <div className="ef-inspector-chips">
              {storedData.map((n) => (
                <button
                  key={n.id}
                  type="button"
                  className="ef-pill"
                  data-tone="teal"
                  title={n.id}
                  onClick={() => onJumpToNode(n.id)}
                >
                  {plainNodeTitle(n)}
                </button>
              ))}
            </div>
          </div>
        ) : null}

        {events.length > 0 ? (
          <div className="ef-inspector-section">
            <h3 className="ef-inspector-section-title">Events</h3>
            <div className="ef-inspector-chips">
              {events.map((n) => (
                <button
                  key={n.id}
                  type="button"
                  className="ef-pill"
                  data-tone="purple"
                  title={n.id}
                  onClick={() => onJumpToNode(n.id)}
                >
                  {plainNodeTitle(n)}
                </button>
              ))}
            </div>
          </div>
        ) : null}

        {qualityPromises.length > 0 ? (
          <div className="ef-inspector-section">
            <h3 className="ef-inspector-section-title">Quality Promises</h3>
            <div className="ef-inspector-chips">
              {qualityPromises.map((n) => (
                <button
                  key={n.id}
                  type="button"
                  className="ef-pill"
                  data-tone="green"
                  title={n.id}
                  onClick={() => onJumpToNode(n.id)}
                >
                  {plainNodeTitle(n)}
                </button>
              ))}
            </div>
          </div>
        ) : null}

        {seams.length > 0 ? (
          <div className="ef-inspector-section">
            <h3 className="ef-inspector-section-title">Seams</h3>
            <div className="ef-inspector-chips">
              {seams.map((n) => (
                <button
                  key={n.id}
                  type="button"
                  className="ef-pill"
                  data-tone="purple"
                  title={n.id}
                  onClick={() => onJumpToNode(n.id)}
                >
                  {plainNodeTitle(n)}
                </button>
              ))}
            </div>
          </div>
        ) : null}

        {relatedDecisions.length > 0 ? (
          <div className="ef-inspector-section">
            <h3 className="ef-inspector-section-title">Related Decisions</h3>
            {openDecisions.length > 0 ? (
              <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                <span style={{ fontSize: 11, color: "var(--ef-amber)", fontWeight: 600 }}>Open</span>
                <div className="ef-inspector-chips">
                  {openDecisions.map((n) => (
                    <button
                      key={n.id}
                      type="button"
                      className="ef-pill"
                      data-tone={isConflictNode(n) ? "red" : "amber"}
                      title={n.id}
                      onClick={() => onJumpToNode(n.id)}
                    >
                      {plainNodeTitle(n)}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
            {resolvedDecisions.length > 0 ? (
              <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                <span style={{ fontSize: 11, color: "var(--ef-teal)", fontWeight: 600 }}>Resolved</span>
                <div className="ef-inspector-chips">
                  {resolvedDecisions.map((n) => (
                    <button
                      key={n.id}
                      type="button"
                      className="ef-pill"
                      data-tone="teal"
                      title={n.id}
                      onClick={() => onJumpToNode(n.id)}
                    >
                      {plainNodeTitle(n)}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

      <form
        className="ef-inspector-footer"
        onSubmit={(event) => {
          event.preventDefault();
          submitQuestion();
        }}
      >
        <input
          type="text"
          className="ef-inspector-chat-input"
          aria-label={`Ask EF Harness about ${title}`}
          placeholder={`Ask EF Harness about ${title}...`}
          value={question}
          onChange={(event) => setQuestion(event.target.value)}
        />
        <button
          type="submit"
          className="ef-inspector-btn primary"
          disabled={busy || question.trim().length === 0}
          aria-label="Send question"
        >
          <IconSend size={14} />
        </button>
      </form>
    </aside>
  );
}
