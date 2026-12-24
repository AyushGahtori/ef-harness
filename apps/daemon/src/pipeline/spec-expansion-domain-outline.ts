/** Spec expansion: the domain outline (roles, entities, screens, states, integrations, endpoints). */

import { DOMAIN_SPEC_PROMPT } from "../prompts/spec-expansion.js";
import { type ProjectStateDb } from "@ef-harness/db";
import { fitOwnerWords } from "@ef-harness/planner";
import { isTouchesTag, type TouchesTag } from "@ef-harness/spec-expansion";
import type { ModelGateway } from "../models/model-gateway.js";
import type { ParsedDecisionInfo, ProjectProfile } from "./spec-expansion-stage.js";
import {
  isGenericTitle,
  paymentsExcludedBySettledDecision,
} from "./spec-expansion-project-graph.js";

interface DomainRoleSpec {
  readonly slug: string;
  readonly title: string;
  readonly admin: boolean;
  readonly unauthenticated: boolean;
}

export interface DomainEntitySpec {
  readonly slug: string;
  readonly title: string;
  readonly personalData: boolean;
  readonly primaryField: string;
}

interface DomainScreenSpec {
  readonly slug: string;
  readonly title: string;
  readonly formInput: boolean;
}

interface DomainStateSpec {
  readonly slug: string;
  readonly title: string;
  readonly terminal: boolean;
}

export interface DomainIntegrationSpec {
  readonly slug: string;
  readonly title: string;
}

export interface DomainEndpointSpec {
  readonly slug: string;
  readonly method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  readonly path: string;
  readonly title: string;
}

export interface DomainExpansionOutline {
  readonly projectTitle: string | null;
  /** The kind of product in common words, without names; what a web search may be told. */
  readonly productKind?: string;
  readonly profile: ProjectProfile | null;
  readonly roles: readonly DomainRoleSpec[];
  readonly entities: readonly DomainEntitySpec[];
  readonly screens: readonly DomainScreenSpec[];
  readonly states: readonly DomainStateSpec[];
  readonly transitions: readonly {
    readonly fromSlug: string;
    readonly toSlug: string;
    readonly kind: "valid";
  }[];
  readonly integrations: readonly DomainIntegrationSpec[];
  readonly endpoints: readonly DomainEndpointSpec[];
  readonly extraTouches: readonly TouchesTag[];
}

const DOMAIN_SPEC_SYSTEM_PROMPT = DOMAIN_SPEC_PROMPT.text;

function sanitizeSlug(raw: unknown, fallback: string): string {
  if (typeof raw !== "string") return fallback;
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 40);
  return cleaned.length > 0 ? cleaned : fallback;
}

export function readDeveloperTurnsText(stateDb: ProjectStateDb): string {
  try {
    const rows = stateDb.writer.all(
      // All of them: the newest is what must not be lost.
      "SELECT text FROM turns WHERE author = 'developer' ORDER BY created_at ASC",
    ) as Array<{ text?: unknown }>;
    return rows
      .map((row) => (typeof row.text === "string" ? row.text.trim() : ""))
      .filter((text) => text.length > 0)
      .join("\n");
  } catch {
    // Isolated fixtures may lack the turns table; an empty transcript is the documented default.
    return "";
  }
}

function parseDomainOutline(raw: unknown): DomainExpansionOutline | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;

  const projectTitle =
    typeof obj.project_title === "string" &&
    obj.project_title.trim().length >= 2 &&
    !isGenericTitle(obj.project_title)
      ? obj.project_title.trim().slice(0, 80)
      : null;

  const profile: ProjectProfile | null =
    obj.profile === "web_saas" || obj.profile === "backend_api" || obj.profile === "headless_cli"
      ? obj.profile
      : null;

  const roles: DomainRoleSpec[] = Array.isArray(obj.roles)
    ? obj.roles.slice(0, 5).flatMap((entry, idx) => {
        if (!entry || typeof entry !== "object") return [];
        const r = entry as Record<string, unknown>;
        const title = typeof r.title === "string" ? r.title.trim().slice(0, 60) : "";
        if (!title) return [];
        return [
          {
            slug: sanitizeSlug(r.slug ?? title, `role_${String(idx + 1)}`),
            title,
            admin: r.admin === true,
            unauthenticated: r.unauthenticated === true,
          },
        ];
      })
    : [];

  const entities: DomainEntitySpec[] = Array.isArray(obj.entities)
    ? obj.entities.slice(0, 6).flatMap((entry, idx) => {
        if (!entry || typeof entry !== "object") return [];
        const e = entry as Record<string, unknown>;
        const title = typeof e.title === "string" ? e.title.trim().slice(0, 60) : "";
        if (!title) return [];
        return [
          {
            slug: sanitizeSlug(e.slug ?? title, `entity_${String(idx + 1)}`),
            title,
            personalData: e.personal_data === true,
            primaryField: sanitizeSlug(e.primary_field, "name"),
          },
        ];
      })
    : [];

  const screens: DomainScreenSpec[] = Array.isArray(obj.screens)
    ? obj.screens.slice(0, 6).flatMap((entry, idx) => {
        if (!entry || typeof entry !== "object") return [];
        const s = entry as Record<string, unknown>;
        const title = typeof s.title === "string" ? s.title.trim().slice(0, 80) : "";
        if (!title) return [];
        return [
          {
            slug: sanitizeSlug(s.slug ?? title, `screen_${String(idx + 1)}`),
            title,
            formInput: s.form_input === true,
          },
        ];
      })
    : [];

  const states: DomainStateSpec[] = Array.isArray(obj.states)
    ? obj.states.slice(0, 5).flatMap((entry, idx) => {
        if (!entry || typeof entry !== "object") return [];
        const st = entry as Record<string, unknown>;
        const title = typeof st.title === "string" ? st.title.trim().slice(0, 40) : "";
        if (!title) return [];
        return [
          {
            slug: sanitizeSlug(st.slug ?? title, `state_${String(idx + 1)}`),
            title,
            terminal: st.terminal === true,
          },
        ];
      })
    : [];

  const stateSlugs = new Set(states.map((s) => s.slug));
  const transitions = Array.isArray(obj.transitions)
    ? obj.transitions.flatMap((entry) => {
        if (!entry || typeof entry !== "object") return [];
        const tr = entry as Record<string, unknown>;
        const fromSlug = sanitizeSlug(tr.from_slug, "");
        const toSlug = sanitizeSlug(tr.to_slug, "");
        if (!fromSlug || !toSlug || fromSlug === toSlug) return [];
        if (!stateSlugs.has(fromSlug) || !stateSlugs.has(toSlug)) return [];
        return [{ fromSlug, toSlug, kind: "valid" as const }];
      })
    : [];

  const integrations: DomainIntegrationSpec[] = Array.isArray(obj.integrations)
    ? obj.integrations.slice(0, 3).flatMap((entry, idx) => {
        if (!entry || typeof entry !== "object") return [];
        const ig = entry as Record<string, unknown>;
        const title = typeof ig.title === "string" ? ig.title.trim().slice(0, 80) : "";
        if (!title) return [];
        return [{ slug: sanitizeSlug(ig.slug ?? title, `integration_${String(idx + 1)}`), title }];
      })
    : [];

  const endpoints: DomainEndpointSpec[] = Array.isArray(obj.endpoints)
    ? obj.endpoints.slice(0, 8).flatMap((entry, idx) => {
        if (!entry || typeof entry !== "object") return [];
        const ep = entry as Record<string, unknown>;
        const rawMethod = typeof ep.method === "string" ? ep.method.trim().toUpperCase() : "GET";
        const method: DomainEndpointSpec["method"] =
          rawMethod === "POST" ||
          rawMethod === "PUT" ||
          rawMethod === "PATCH" ||
          rawMethod === "DELETE"
            ? rawMethod
            : "GET";
        const rawPath =
          typeof ep.path === "string" && ep.path.trim().startsWith("/")
            ? ep.path.trim().slice(0, 80)
            : "";
        const title = typeof ep.title === "string" ? ep.title.trim().slice(0, 80) : rawPath;
        if (!rawPath || !title) return [];
        return [
          {
            slug: sanitizeSlug(
              ep.slug ?? `${method.toLowerCase()}_${rawPath}`,
              `endpoint_${String(idx + 1)}`,
            ),
            method,
            path: rawPath,
            title,
          },
        ];
      })
    : [];

  const extraTouches = Array.isArray(obj.extra_touches)
    ? obj.extra_touches.filter(
        (tag): tag is TouchesTag => typeof tag === "string" && isTouchesTag(tag),
      )
    : [];

  if (
    entities.length === 0 &&
    screens.length === 0 &&
    roles.length === 0 &&
    projectTitle === null
  ) {
    return null;
  }

  return {
    ...(typeof obj.product_kind === "string" ? { productKind: obj.product_kind.slice(0, 80) } : {}),
    projectTitle,
    profile,
    roles,
    entities,
    screens,
    states,
    transitions,
    integrations,
    endpoints,
    extraTouches,
  };
}

export async function extractDomainOutline(input: {
  readonly title: string;
  readonly decisions: readonly ParsedDecisionInfo[];
  readonly developerTurnsText: string;
  readonly modelGateway: ModelGateway | undefined;
  /** Called when the model path failed or returned nothing usable, so the caller can mark the stage degraded. */
  readonly onDegraded?: (part: string, error?: unknown) => void;
}): Promise<DomainExpansionOutline | null> {
  if (!input.modelGateway) return null;
  try {
    const adapter = input.modelGateway.adapterForRole("discoveryPrimary");
    const response = await adapter.completeJson({
      zone2: DOMAIN_SPEC_SYSTEM_PROMPT,
      messages: [
        {
          role: "user",
          text: JSON.stringify({
            title: input.title,
            developer_turns: fitOwnerWords(input.developerTurnsText, 2_000).text,
            decisions: input.decisions.map((d) => ({
              criterion: d.criterionId,
              title: d.title,
              value: d.value ?? d.text,
            })),
          }),
        },
      ],
      feature: "spec-expansion:domain-spec",
      stage: "spec_expansion",
      activityLabel: "Spec Expansion",
      taskProfile: { kind: "spec_expansion" },
    });
    const outline = parseDomainOutline(response.parsed);
    if (!outline) {
      input.onDegraded?.("domain_outline");
      return null;
    }
    // Only a settled decision that explicitly excludes payments drops them. "Free" or "local" alone never does.
    if (paymentsExcludedBySettledDecision(input.decisions)) {
      return {
        ...outline,
        entities: outline.entities.filter(
          (e) => !/\b(payment|billing|subscription|invoice|stripe)\b/i.test(`${e.slug} ${e.title}`),
        ),
        integrations: outline.integrations.filter(
          (i) =>
            !/\b(payment|billing|subscription|stripe|checkout)\b/i.test(`${i.slug} ${i.title}`),
        ),
        extraTouches: outline.extraTouches.filter((t) => t !== "money"),
      };
    }
    return outline;
  } catch (error) {
    input.onDegraded?.("domain_outline", error);
    return null;
  }
}
