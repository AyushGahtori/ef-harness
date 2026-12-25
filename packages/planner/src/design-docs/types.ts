import type { GoldPlanInput } from "../views-export/gold-plans/types.js";

export type DesignDocumentKind = "architecture" | "feature" | "plan";

/**
 * One Markdown document to author from the assembled plan. `facts` is the document-specific input;
 * the project-wide brief is shared by every document in the session snapshot.
 */
export interface DesignDocumentSpec {
  readonly id: string;
  readonly kind: DesignDocumentKind;
  readonly path: string;
  readonly title: string;
  readonly featureId?: string;
  readonly facts: Record<string, unknown>;
  /** The product's own screens, addresses and tables: an architecture document that hardly names them is sent back. */
  readonly names?: readonly string[];
}

/** The common project brief and the documents that a planning run should write. */
export interface DesignDocumentBundle {
  readonly shared: Record<string, unknown>;
  readonly documents: readonly DesignDocumentSpec[];
}

export interface DesignDocumentOptions {
  readonly projectTitle?: string;
  readonly researchFacts?: readonly DesignResearchFact[];
  readonly maxTasksPerFeature?: number;
}

export interface DesignResearchFact {
  readonly id: string;
  readonly title: string;
  readonly text: string;
  readonly source?: string;
  readonly url?: string;
}

export type DesignDocumentInput = GoldPlanInput;
