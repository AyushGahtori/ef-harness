import type { DiscoveryPromptOrchestrator } from "../prompts/discovery-prompt-orchestrator.js";
import type { CatalogQuestion, CriterionState, QuestionOption } from "./types.js";
import { plainLabel } from "./plain-english.js";

export interface ClarifyRequest {
  readonly questionId: string;
  readonly criterionId: string;
  readonly criterionLabel: string;
  readonly previousText: string;
  readonly options: readonly QuestionOption[];
  readonly quotes?: readonly string[];
  readonly situation?: string;
}

export interface ClarifyResponse {
  readonly text: string;
  readonly options: readonly QuestionOption[];
  /** True when no model wrote it: the text is the stock wording. */
  readonly fallback?: boolean;
}

/**
 * Local port for Task 070 `clarify@1`.
 */
export interface ClarifyPort {
  rephrase(request: ClarifyRequest): ClarifyResponse;
}

export interface AsyncClarifyPort extends ClarifyPort {
  rephraseAsync(request: ClarifyRequest): Promise<ClarifyResponse>;
}

export type ClarifyOrchestrator = Pick<DiscoveryPromptOrchestrator, "runClarify">;

export class DeterministicClarifyRephraser implements ClarifyPort {
  rephrase(request: ClarifyRequest): ClarifyResponse {
    const label = request.criterionLabel.trim().length > 0 ? request.criterionLabel.trim() : "this product choice";
    let text = `Let's decide this with a concrete choice: ${label}.`;
    if (text === request.previousText.trim()) {
      text = `${text} Pick one option.`;
    }
    return { text, options: request.options, fallback: true };
  }
}

/**
 * Clarifier backed by `DiscoveryPromptOrchestrator.runClarify` (`clarify@1`)
 * with deterministic fallback when offline or unset.
 */
export class OrchestratorClarifyRephraser implements AsyncClarifyPort {
  constructor(
    private readonly orchestrator?: ClarifyOrchestrator,
    private readonly fallback: ClarifyPort = new DeterministicClarifyRephraser(),
  ) {}

  rephrase(request: ClarifyRequest): ClarifyResponse {
    return this.fallback.rephrase(request);
  }

  async rephraseAsync(request: ClarifyRequest): Promise<ClarifyResponse> {
    if (!this.orchestrator) {
      return this.fallback.rephrase(request);
    }
    const quotes =
      request.quotes && request.quotes.length > 0
        ? request.quotes
        : [request.previousText.trim().length > 0 ? request.previousText : request.criterionLabel];
    try {
      const result = await this.orchestrator.runClarify({
        questionId: request.questionId,
        criterionId: request.criterionId,
        quotes,
        options: request.options.map((option) => ({
          id: option.id,
          label: option.label,
          recommended: option.recommended,
        })),
        situation: request.situation ?? request.criterionLabel,
      });
      if (!result.ok || result.blocked !== null || result.text.trim().length === 0) {
        return this.fallback.rephrase(request);
      }
      const options: QuestionOption[] =
        result.options.length > 0
          ? result.options.map((option) => ({
              id: option.id,
              label: option.label,
              recommended: option.recommended === true,
            }))
          : [...request.options];
      return { text: result.text.trim(), options };
    } catch {
      return this.fallback.rephrase(request);
    }
  }
}

export interface NagAdjustment {
  readonly text: string;
  readonly options: readonly QuestionOption[];
  readonly rephrased: boolean;
  readonly offerDefaultOrDefer: boolean;
}

export class AntiNagGuard {
  private readonly orchestratorClarifier: OrchestratorClarifyRephraser | null;

  constructor(
    private readonly clarify: ClarifyPort,
    orchestrator?: ClarifyOrchestrator,
  ) {
    this.orchestratorClarifier = orchestrator ? new OrchestratorClarifyRephraser(orchestrator, clarify) : null;
  }

  adjust(
    question: CatalogQuestion,
    covered: readonly CriterionState[],
    criterionIds: readonly string[],
  ): NagAdjustment {
    const context = buildAdjustmentContext(question, covered, criterionIds);
    let text = question.text;
    let options = [...question.options];
    let rephrased = false;

    if (context.skipCount >= 1 || context.ambiguous) {
      const response = this.clarify.rephrase({
        questionId: question.id,
        criterionId: context.primaryCriterionId,
        criterionLabel: context.label,
        previousText: question.text,
        options,
      });
      text = ensureDistinctRephrase(response.text, question.text, context.label);
      options = [...response.options];
      rephrased = true;
    }

    return finalizeAdjustment(text, options, rephrased, context.skipCount, context.mustAsk);
  }

  async adjustAsync(
    question: CatalogQuestion,
    covered: readonly CriterionState[],
    criterionIds: readonly string[],
    optionsInput: {
      readonly quotes?: readonly string[];
      readonly forceRephrase?: boolean;
      /** A question shown for the first time keeps its own wording when no model can reword it. */
      readonly keepOriginalOnFailure?: boolean;
    } = {},
  ): Promise<NagAdjustment> {
    const context = buildAdjustmentContext(question, covered, criterionIds);
    let text = question.text;
    let options = [...question.options];
    let rephrased = false;

    if (optionsInput.forceRephrase || context.skipCount >= 1 || context.ambiguous) {
      const request: ClarifyRequest = {
        questionId: question.id,
        criterionId: context.primaryCriterionId,
        criterionLabel: context.label,
        previousText: question.text,
        options,
        ...(optionsInput.quotes ? { quotes: optionsInput.quotes } : {}),
        situation: context.label,
      };
      const response = this.orchestratorClarifier
        ? await this.orchestratorClarifier.rephraseAsync(request)
        : isAsyncClarifyPort(this.clarify)
          ? await this.clarify.rephraseAsync(request)
          : this.clarify.rephrase(request);
      const neverAsked = context.skipCount === 0 && !context.ambiguous;
      if (!(response.fallback === true && optionsInput.keepOriginalOnFailure === true && neverAsked)) {
        text = ensureDistinctRephrase(response.text, question.text, context.label);
        options = [...response.options];
        rephrased = true;
      }
    }

    return finalizeAdjustment(text, options, rephrased, context.skipCount, context.mustAsk);
  }
}

function isAsyncClarifyPort(port: ClarifyPort): port is AsyncClarifyPort {
  return typeof (port as Partial<AsyncClarifyPort>).rephraseAsync === "function";
}

function buildAdjustmentContext(
  question: CatalogQuestion,
  covered: readonly CriterionState[],
  criterionIds: readonly string[],
): {
  readonly skipCount: number;
  readonly ambiguous: boolean;
  readonly mustAsk: boolean;
  readonly primaryCriterionId: string;
  readonly label: string;
} {
  const skipCount = covered.reduce((max, criterion) => Math.max(max, criterion.skipCount), 0);
  const ambiguous = covered.some((criterion) => criterion.ambiguous);
  const mustAsk = question.mustAsk || covered.some((criterion) => criterion.mustAsk);
  const primary = covered[0];
  const label = plainLabel(primary?.label ?? "this product choice", criterionIds);
  return {
    skipCount,
    ambiguous,
    mustAsk,
    primaryCriterionId: primary?.id ?? question.id,
    label,
  };
}

function ensureDistinctRephrase(candidate: string, previousText: string, label: string): string {
  if (candidate.trim() === previousText.trim()) {
    return `Let's decide this with a concrete choice: ${label}. Pick one option.`;
  }
  return candidate;
}

function finalizeAdjustment(
  text: string,
  options: readonly QuestionOption[],
  rephrased: boolean,
  skipCount: number,
  mustAsk: boolean,
): NagAdjustment {
  if (skipCount >= 2 && !mustAsk) {
    return {
      text,
      rephrased: true,
      offerDefaultOrDefer: true,
      options: [
        { id: "use_recommended_default", label: "Use recommended default", recommended: true },
        { id: "defer_for_later", label: "Defer for later", recommended: false },
      ],
    };
  }
  return { text, options, rephrased, offerDefaultOrDefer: false };
}
