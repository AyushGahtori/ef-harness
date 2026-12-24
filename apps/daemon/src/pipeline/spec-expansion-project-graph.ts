/** Spec expansion: the settled project graph and materialized spec nodes. */

import { type KnowledgeGraphRepo, type ProjectStateDb } from "@ef-harness/db";
import {
  isTouchesTag,
  readyReadiness,
  type AxisNode,
  type SettledProjectGraph,
  type TouchesTag,
} from "@ef-harness/spec-expansion";
import type {
  ParsedDecisionInfo,
  ProjectProfile,
  StateTransition,
} from "./spec-expansion-stage.js";
import { asRecord, featureNodeId } from "./spec-expansion-support.js";
import type {
  DomainEndpointSpec,
  DomainEntitySpec,
  DomainExpansionOutline,
  DomainIntegrationSpec,
} from "./spec-expansion-domain-outline.js";
import { scheduleAwareText } from "./spec-expansion-contradictions.js";

const PAYMENT_CRITERION =
  /\b(?:payments?|billing|monetization|monetisation|checkout|subscriptions?)\b/i;

const PAYMENTS_EXCLUDED_VALUE =
  /^\s*(?:none|no|n\/a|not applicable|disabled|off|false)\s*$|\b(?:no payments?|no billing|no subscriptions?|without payments?|payments? (?:are |is )?(?:out of scope|excluded|not needed|disabled))\b/i;

/** "No login", "without accounts", "don't need to sign in" and the like. */
const NO_LOGIN =
  /\b(?:no|without(?:\s+(?:a|an|any))?|(?:don'?t|do not|does not|doesn'?t)\s+(?:need|want)(?:\s+to)?(?:\s+(?:a|an|any))?)\s+(?:user\s+)?(?:log[\s-]?ins?|logging[\s-]?in|sign[\s-]?(?:in|up)s?|signing[\s-]?(?:in|up)|accounts?|passwords?|authentication)(?:\s+(?:wall|needed|required|page|screen))?\b/gi;
const AUTH_PATH = /^\/api(?:\/private)?\/(?:(?:auth|login|logout|signin|sign-in|signup|sign-up|register)(?:\/|$)|session(?:\/|$))/i;
const SOFT_DELETE = /soft[_ -]?delete|can be restored|restorable/i;
/** "No soft delete" and "not restorable" say the opposite. */
const NO_SOFT_DELETE = /\b(?:no|not|without|never|cannot|can'?t|don'?t|do not)\b[^.;,]{0,20}?(?:soft[_ -]?delete\w*|be restored|restorable)/gi;

/** True when an answer asks for deleted things to be kept and brought back. */
export const saysSoftDelete = (text: string): boolean => SOFT_DELETE.test(text.replace(NO_SOFT_DELETE, ""));

/** True when a settled payment/billing decision says there are no payments. */
export function paymentsExcludedBySettledDecision(
  decisions: readonly ParsedDecisionInfo[],
): boolean {
  return decisions.some(
    (decision) =>
      decision.status === "settled" &&
      PAYMENT_CRITERION.test(`${decision.criterionId} ${decision.title}`) &&
      PAYMENTS_EXCLUDED_VALUE.test(decision.value ?? decision.text),
  );
}

/** Entity names listed by a settled `data.entities` decision ("A, B and C"), as outline seeds. */
export function entitiesFromDecisions(
  decisions: readonly ParsedDecisionInfo[],
): DomainEntitySpec[] {
  const decision = decisions.find(
    (item) => item.criterionId === "data.entities" && item.status === "settled",
  );
  const raw = decision?.value ?? "";
  const names = raw
    .split(/,|;|\band\b|\n/i)
    .map((part) =>
      part
        .replace(/\([^)]*\)/g, "")
        .replace(/[^A-Za-z0-9 _-]/g, "")
        .trim(),
    )
    .filter((part) => part.length >= 2 && part.length <= 40);
  return [...new Set(names)].slice(0, 12).map((name) => {
    const slug = name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_|_$/g, "");
    return {
      slug,
      title: name
        .split(/[\s_-]+/)
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
        .join(""),
      personalData: false,
      primaryField: "name",
    };
  });
}

export function isGenericTitle(value: string): boolean {
  const normalized = value.trim().toLowerCase();
  return (
    normalized.length === 0 ||
    normalized === "default project" ||
    normalized === "untitled project" ||
    normalized === "default"
  );
}

export function inferTitleFromText(
  decisions: readonly ParsedDecisionInfo[],
  developerTurnsText: string,
): string | null {
  const decisionValues = decisions.map((d) => d.value ?? d.text).join("\n");
  const combined = `${decisionValues}\n${developerTurnsText}`;
  const purpose = decisions.find(
    (d) => d.criterionId === "product.purpose" && d.status === "settled",
  )?.value;
  const named = purpose === undefined || purpose === null ? null : titleFromPhrase(purpose);
  if (named !== null) return named;
  return titleFromPhrase(combined);
}

/** A short title from the first "build a ..." phrase in the text, or null. */
function titleFromPhrase(text: string): string | null {
  const quotedOrNamed = /\bbuild(?:ing)?\s+(?:a|an|the)?\s*([a-z0-9][a-z0-9\s-]{2,36})/i.exec(text);
  if (quotedOrNamed?.[1]) {
    const cleaned = quotedOrNamed[1]
      .replace(/\b(app|web\s+app|tool|platform|that|which|for|it|works)\b.*$/i, "")
      .trim();
    if (cleaned.length >= 3) {
      return cleaned
        .split(/\s+/)
        .slice(0, 4)
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
        .join(" ");
    }
  }
  return null;
}

export function resolveProjectTitle(
  stateDb: ProjectStateDb,
  workItemId: string,
  currentTitle: string,
  outline: DomainExpansionOutline | null,
  decisions: readonly ParsedDecisionInfo[],
  developerTurnsText: string,
): string {
  const generic = isGenericTitle(currentTitle) || currentTitle.trim() === workItemId;
  const candidate =
    outline?.projectTitle ?? (generic ? inferTitleFromText(decisions, developerTurnsText) : null);
  const resolved = generic && candidate ? candidate : currentTitle;
  if (generic && candidate && resolved !== currentTitle) {
    stateDb.setMeta("project_title", resolved);
    try {
      stateDb.writer.run("UPDATE work_items SET title = ? WHERE id = ?", [resolved, workItemId]);
    } catch {
      // Ignore if work_items row is absent in isolated fixtures.
    }
  }
  return resolved;
}

export function buildSettledProjectGraph(
  projectId: string,
  workItemId: string,
  title: string,
  decisions: readonly ParsedDecisionInfo[],
  developerTurnsText = "",
  outline: DomainExpansionOutline | null = null,
): SettledProjectGraph {
  const fid = featureNodeId(workItemId);
  const combinedText = `${title}\n${developerTurnsText}\n${decisions
    .map((d) => `${d.criterionId} ${d.title} ${d.value ?? d.text}`)
    .join("\n")}`;

  const profile: ProjectProfile =
    outline?.profile ??
    (/\bcli\b|\bheadless\b/i.test(combinedText)
      ? "headless_cli"
      : /\bapi_only\b|\bbackend_api\b/i.test(combinedText)
        ? "backend_api"
        : "web_saas");

  const rolesDecision = decisions.find((d) => d.criterionId === "actors.roles");
  const audienceDecision = decisions.find((d) => d.criterionId === "product.audience");
  const integrationsDecision = decisions.find((d) => d.criterionId === "integrations.external");
  const privacyDecision = decisions.find((d) => d.criterionId === "privacy.class");
  const authText = `${rolesDecision?.value ?? ""} ${audienceDecision?.value ?? ""} ${developerTurnsText}`;
  const multiRole = /\b(admin|owner_and_admin|multiple|separate)\b/i.test(authText);
  const hasAccounts = /\b(signups?|sign[\s-]?(?:up|in)|log[\s-]?in|accounts?|passwords?|owner_and_admin|member|profile)\b/i.test(
    authText.replace(NO_LOGIN, "").replace(/\bsingle_role\b/gi, ""),
  );
  const singleUserNoLogin =
    !multiRole &&
    !hasAccounts &&
    (/\b(single_operator|just me|single_role)\b/i.test(authText) || authText.match(NO_LOGIN) !== null);
  const noExternalIntegrations =
    integrationsDecision?.status === "settled" &&
    /^\s*(?:none|no|local_only)\s*$/i.test(integrationsDecision.value ?? integrationsDecision.text);
  const noPersonalData =
    privacyDecision?.status === "settled" &&
    /\bno_personal_data\b|\bno personal data\b/i.test(privacyDecision.value ?? privacyDecision.text);

  const softDelete = decisions.some((d) => saysSoftDelete(d.value ?? d.text));
  const said = `${developerTurnsText}\n${decisions.map((d) => d.value ?? d.text).join("\n")}`;
  // Operations on a record that the answers rule out, or that nobody asked for in a one-person app.
  const omitOps = [
    ...(softDelete ? ["hard_delete"] : []),
    ...(singleUserNoLogin
      ? ["ownership_transfer", ...(/\barchiv/i.test(said) ? [] : ["archive"]), ...(softDelete || /\b(?:restore|undo|trash)/i.test(said) ? [] : ["restore"])]
      : []),
  ];

  const touchesSet = new Set<TouchesTag>();
  if (profile !== "headless_cli") {
    touchesSet.add("interactive_ui");
    touchesSet.add("route");
  }
  if (!singleUserNoLogin) {
    touchesSet.add("authz");
  }
  touchesSet.add("user_content");

  if (
    /\b(add|edit|create|form|input|note|caption|profile|submit|sample_plus_add)\b/i.test(
      combinedText,
    )
  ) {
    touchesSet.add("form_input");
  }
  if (/\b(photo|image|upload|camera|file|media|avatar|picture)\b/i.test(combinedText)) {
    touchesSet.add("file_upload");
  }
  if (
    !noPersonalData &&
    /\b(owner|user|email|profile|account|contact|signup|signups|login|match)\b/i.test(combinedText)
  ) {
    touchesSet.add("personal_data");
  }
  const authRelevantText = combinedText.replace(
    /\b(?:no\s+login(?:\s+wall)?|no\s+sign[\s-]?ups?|without\s+login|single_role)\b/gi,
    "",
  );
  if (
    !singleUserNoLogin &&
    /\b(signup|signups|sign[\s-]?ups?|login|accounts?|sessions?|passwords?|oauth|jwt)\b/i.test(
      authRelevantText,
    )
  ) {
    touchesSet.add("authn");
  }
  if (/\b(cutoff|schedule|print|time|deadline)\b/i.test(combinedText)) {
    touchesSet.add("scheduling");
    touchesSet.add("time_display");
  }
  if (/\b(delete|remove|reset|archive|destructive)\b/i.test(combinedText)) {
    touchesSet.add("destructive_write");
  }
  if (
    !noExternalIntegrations &&
    /\b(external|webhook|sync|cloud|stripe|twilio|sendgrid|oauth)\b/i.test(
      combinedText,
    )
  ) {
    touchesSet.add("external_api");
  }
  if (/\b(sqlite|local|storage|indexeddb|migration|persist)\b/i.test(combinedText)) {
    touchesSet.add("migration");
  }
  for (const tag of outline?.extraTouches ?? []) {
    // The model's outline cannot bring back what the person's answers ruled out.
    if (noPersonalData && tag === "personal_data") continue;
    if (singleUserNoLogin && (tag === "authn" || tag === "authz")) continue;
    touchesSet.add(tag);
  }

  const touches = [...touchesSet].filter((tag): tag is TouchesTag => isTouchesTag(tag));
  const nodes: AxisNode[] = [
    {
      nodeId: fid,
      kind: "feature",
      title,
      touches,
      featureId: fid,
      attrs: {},
    },
  ];

  for (const decision of decisions) {
    nodes.push({
      nodeId: decision.nodeId,
      kind: "decision",
      title: decision.title,
      touches: [],
      featureId: fid,
      attrs: {
        basis: decision.rawBasis ?? "derived",
        criterionId: decision.criterionId,
      },
    });
  }

  // Without a way to sign in there is no visitor to tell apart from the owner.
  const outlineRoles = (outline?.roles ?? []).filter((r) => !(singleUserNoLogin && r.unauthenticated));
  if (outline && outlineRoles.length > 0) {
    const hasUnauth = outlineRoles.some((r) => r.unauthenticated);
    if (!hasUnauth && !singleUserNoLogin) {
      nodes.push({
        nodeId: "role.visitor",
        kind: "role",
        title: "Unauthenticated Visitor",
        touches: ["authn"],
        featureId: fid,
        attrs: { unauthenticated: true, anonymous: true },
      });
    }
    for (const role of outlineRoles) {
      nodes.push({
        nodeId: `role.${role.slug}`,
        kind: "role",
        title: role.title,
        touches: singleUserNoLogin ? [] : role.unauthenticated ? ["authn"] : ["authz"],
        featureId: fid,
        attrs: {
          ...(role.admin ? { admin: true } : {}),
          ...(role.unauthenticated ? { unauthenticated: true, anonymous: true } : {}),
        },
      });
    }
  } else {
    if (!singleUserNoLogin) {
      nodes.push({
        nodeId: "role.visitor",
        kind: "role",
        title: "Unauthenticated Visitor",
        touches: ["authn"],
        featureId: fid,
        attrs: { unauthenticated: true, anonymous: true },
      });
    }
    nodes.push({
      nodeId: hasAccounts ? "role.member" : "role.owner",
      kind: "role",
      title: hasAccounts ? "Registered Member" : "Primary Owner",
      touches: singleUserNoLogin ? [] : ["authz"],
      featureId: fid,
      attrs: {},
    });
    if (multiRole) {
      nodes.push({
        nodeId: "role.admin",
        kind: "role",
        title: "Admin",
        touches: ["authz"],
        featureId: fid,
        attrs: { admin: true },
      });
    }
  }

  const isLocalFile = /\b(sqlite|local|indexeddb|localstorage|browser)\b/i.test(combinedText);
  const entitiesToAdd: DomainEntitySpec[] =
    outline && outline.entities.length > 0
      ? [...outline.entities]
      : inferFallbackEntities(decisions, touchesSet.has("personal_data"));

  for (const entity of entitiesToAdd) {
    nodes.push({
      nodeId: `entity.${entity.slug}`,
      kind: "entity",
      title: entity.title,
      touches: entity.personalData && !noPersonalData ? ["personal_data"] : ["user_content"],
      featureId: fid,
      attrs: {
        shared: true,
        persisted: true,
        ...(isLocalFile ? { fileLock: true } : {}),
        ...(noPersonalData ? { noPersonalData: true } : {}),
        ...Object.fromEntries(omitOps.map((op) => [`omit_${op}`, true])),
      },
    });
  }

  if (profile !== "headless_cli") {
    const primaryEntity = entitiesToAdd[0]!;
    if (outline && outline.screens.length > 0) {
      for (const screen of outline.screens) {
        nodes.push({
          nodeId: `screen.${screen.slug}`,
          kind: "screen",
          title: screen.title,
          touches: screen.formInput ? ["interactive_ui", "form_input"] : ["interactive_ui"],
          featureId: fid,
          attrs: singleUserNoLogin ? { noAccounts: true } : {},
        });
      }
      if (outline.screens.some((s) => s.formInput) || touchesSet.has("form_input")) {
        nodes.push({
          nodeId: `field.${primaryEntity.slug}_${primaryEntity.primaryField}`,
          kind: "field",
          title: `${primaryEntity.title}.${primaryEntity.primaryField}`,
          touches: ["form_input"],
          featureId: fid,
          attrs: { required: true, min: 1, max: 120 },
        });
      }
    } else {
      nodes.push(
        {
          nodeId: "screen.primary",
          kind: "screen",
          title: "Primary Browse Screen",
          touches: ["interactive_ui"],
          featureId: fid,
          attrs: singleUserNoLogin ? { noAccounts: true } : {},
        },
        {
          nodeId: "screen.collection",
          kind: "screen",
          title: "Saved Collection Screen",
          touches: ["interactive_ui"],
          featureId: fid,
          attrs: {},
        },
      );
      if (touchesSet.has("form_input")) {
        nodes.push({
          nodeId: "screen.entry_form",
          kind: "screen",
          title: "Create / Edit Form",
          touches: ["interactive_ui", "form_input"],
          featureId: fid,
          attrs: {},
        });
        nodes.push({
          nodeId: `field.${primaryEntity.slug}_name`,
          kind: "field",
          title: `${primaryEntity.title}.name`,
          touches: ["form_input"],
          featureId: fid,
          attrs: { required: true, min: 1, max: 120 },
        });
      }
    }
  }

  let transitions: StateTransition[];
  if (outline && outline.states.length >= 2 && outline.transitions.length > 0) {
    transitions = outline.transitions.map((t) => ({
      nodeId: `transition.${t.fromSlug}_${t.toSlug}`,
      fromStateId: `state.${t.fromSlug}`,
      toStateId: `state.${t.toSlug}`,
      kind: t.kind,
    }));
    for (const t of transitions) {
      nodes.push({
        nodeId: t.nodeId,
        kind: "decision",
        title: t.nodeId,
        touches: [],
        featureId: fid,
        attrs: {},
      });
    }
    for (const s of outline.states) {
      nodes.push({
        nodeId: `state.${s.slug}`,
        kind: "state",
        title: s.title,
        touches: [],
        featureId: fid,
        attrs: { machine: "primary", ...(s.terminal ? { terminal: true } : {}) },
      });
    }
  } else {
    transitions = [
      {
        nodeId: "transition.open_completed",
        fromStateId: "state.open",
        toStateId: "state.completed",
        kind: "valid",
      },
      {
        nodeId: "transition.open_archived",
        fromStateId: "state.open",
        toStateId: "state.archived",
        kind: "valid",
      },
      {
        nodeId: "transition.completed_archived",
        fromStateId: "state.completed",
        toStateId: "state.archived",
        kind: "valid",
      },
    ];
    for (const t of transitions) {
      nodes.push({
        nodeId: t.nodeId,
        kind: "decision",
        title: t.nodeId,
        touches: [],
        featureId: fid,
        attrs: {},
      });
    }
    nodes.push(
      {
        nodeId: "state.open",
        kind: "state",
        title: "open",
        touches: [],
        featureId: fid,
        attrs: { machine: "primary" },
      },
      {
        nodeId: "state.completed",
        kind: "state",
        title: "completed",
        touches: [],
        featureId: fid,
        attrs: { machine: "primary" },
      },
      {
        nodeId: "state.archived",
        kind: "state",
        title: "archived",
        touches: [],
        featureId: fid,
        attrs: { machine: "primary", terminal: true },
      },
    );
  }

  const integrationsToAdd: DomainIntegrationSpec[] =
    outline !== null
      ? [...outline.integrations]
      : noExternalIntegrations
        ? []
        : [
            {
              slug: "persistence",
              title: isLocalFile
                ? "Local Storage / Persistence Adapter"
                : "Persistence & Asset Service",
            },
          ];
  for (const ig of integrationsToAdd) {
    nodes.push({
      nodeId: `integration.${ig.slug}`,
      kind: "integration",
      title: ig.title,
      touches: ["external_api"],
      featureId: fid,
      attrs: {},
    });
  }

  if (profile !== "headless_cli") {
    const proposed =
      outline && outline.endpoints.length > 0
        ? outline.endpoints
        : inferFallbackEndpoints(said, entitiesToAdd, touchesSet);
    // A sign-in route has no place in an app without login. A stored thing called "session" keeps its route.
    const sessionIsData = entitiesToAdd.some((entity) => entity.slug === "session");
    const endpointsToAdd = proposed.filter((ep) => !singleUserNoLogin || sessionIsData || !AUTH_PATH.test(ep.path));
    for (const ep of endpointsToAdd) {
      const epTouches: TouchesTag[] = ["route"];
      if (!singleUserNoLogin) epTouches.push("authz");
      if (ep.method !== "GET") epTouches.push("form_input");
      nodes.push({
        nodeId: `endpoint.${ep.slug}`,
        kind: "endpoint",
        title: `${ep.method} ${ep.path} — ${ep.title}`,
        touches: epTouches,
        featureId: fid,
        attrs: { method: ep.method, path: ep.path, ...(singleUserNoLogin ? { public: true, noAccounts: true } : {}) },
      });
    }
  }

  return {
    projectId,
    profile,
    touches,
    nodes,
    transitions,
    readiness: readyReadiness(),
  };
}

function inferFallbackEndpoints(
  combinedText: string,
  entities: readonly DomainEntitySpec[],
  touches: ReadonlySet<TouchesTag>,
): DomainEndpointSpec[] {
  const endpoints: DomainEndpointSpec[] = [];
  if (touches.has("authn") || /\b(auth|login|signup|session|onboarding)\b/i.test(combinedText)) {
    endpoints.push({
      slug: "auth_session",
      method: "POST",
      path: "/api/auth/session",
      title: "Authenticate or create user session",
    });
  }
  const primary = entities[0] ?? {
    slug: "item",
    title: "Item",
    personalData: false,
    primaryField: "name",
  };
  endpoints.push({
    slug: `list_${primary.slug}`,
    method: "GET",
    path: `/api/${primary.slug}s`,
    title: `List ${primary.title} items`,
  });
  endpoints.push({
    slug: `mutate_${primary.slug}`,
    method: "POST",
    path: `/api/${primary.slug}s`,
    title: `Create or record ${primary.title} action`,
  });
  if (touches.has("money") || /\b(stripe|checkout|buy now|order|payment)\b/i.test(combinedText)) {
    endpoints.push({
      slug: "checkout_order",
      method: "POST",
      path: "/api/checkout",
      title: "Create checkout / payment session",
    });
  }
  return endpoints;
}

export function inferFallbackEntities(
  decisions: readonly ParsedDecisionInfo[],
  hasPersonalData: boolean,
): DomainEntitySpec[] {
  // Seeds come only from the settled `data.entities` decision; with none, one generic record.
  const fromDecision = entitiesFromDecisions(decisions);
  if (fromDecision.length > 0) {
    return fromDecision.map((entity, index) =>
      index === 0 ? { ...entity, personalData: hasPersonalData } : entity,
    );
  }
  return [
    {
      slug: "primaryrecord",
      title: "PrimaryRecord",
      personalData: hasPersonalData,
      primaryField: "name",
    },
  ];
}

export function syncMaterializedSpecNodes(
  repo: KnowledgeGraphRepo,
  workItemId: string,
  decisions: readonly ParsedDecisionInfo[],
): void {
  const updates: Array<{
    readonly id: string;
    readonly title: string;
    readonly text: string;
    readonly status: "active" | "draft";
    readonly fields: Record<string, unknown>;
    readonly expectedVersion: number;
  }> = [];

  for (const decision of decisions) {
    if (decision.status !== "settled") continue;
    const specId = `spec:${workItemId}:${decision.criterionId}`;
    const existing = repo.getNode(specId);
    if (!existing) continue;
    const targetText = scheduleAwareText(decision.criterionId, decision.value ?? decision.text);
    const nextBasis = decision.rawBasis ?? "derived";
    const nextStatus = nextBasis === "proposed" ? "draft" : "active";
    if (
      existing.text === targetText &&
      existing.basis === nextBasis &&
      existing.status === nextStatus
    ) {
      continue;
    }
    const existingFields = asRecord(existing.fields) ?? {};
    updates.push({
      id: specId,
      title: decision.title,
      text: targetText,
      status: nextStatus,
      fields: {
        ...existingFields,
        basis: nextBasis,
        work_item: workItemId,
        criterionId: decision.criterionId,
        ...(decision.groupId ? { groupId: decision.groupId } : {}),
        ...(decision.selectedOptionId ? { selectedOptionId: decision.selectedOptionId } : {}),
        record_type: "materialized_requirement",
        ears_text: targetText,
      },
      expectedVersion: existing.version,
    });
  }

  if (updates.length === 0) return;
  repo.commitChangeSet({
    origin: "kernel",
    author: "spec-expansion",
    summary: "Sync updated settled decisions into spec items",
    reads: updates.map((item) => ({ target: item.id, version: item.expectedVersion })),
    nodes: updates.map((item) => ({
      op: "update" as const,
      id: item.id,
      class: "compatible" as const,
      title: item.title,
      text: item.text,
      status: item.status,
      fields: item.fields,
    })),
  });
}
