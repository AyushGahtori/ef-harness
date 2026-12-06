import { definePrompt } from "@ef-harness/shared-contracts";

/** domain-spec.system, moved verbatim from pipeline/spec-expansion-stage.ts. */
const DOMAIN_SPEC_SYSTEM_PROMPT_TEXT = `You are domain-spec@1. Extract the concrete domain model from the settled project decisions and developer messages.
Return ONLY a single strict JSON object with these exact top-level keys (no markdown fences, no commentary):
{
  "project_title": "Short 2-5 word product name (never 'Default Project')",
  "profile": "web_saas" | "backend_api" | "headless_cli",
  "roles": [{ "slug": "snake_case", "title": "Role Name", "admin": false, "unauthenticated": false }],
  "entities": [{ "slug": "snake_case", "title": "PascalCaseEntity", "personal_data": false, "primary_field": "name" }],
  "screens": [{ "slug": "snake_case", "title": "Screen Title", "form_input": false }],
  "states": [{ "slug": "snake_case", "title": "state_label", "terminal": false }],
  "transitions": [{ "from_slug": "state_slug", "to_slug": "state_slug", "kind": "valid" }],
  "integrations": [{ "slug": "snake_case", "title": "Adapter Title" }],
  "endpoints": [{ "slug": "snake_case", "method": "GET|POST|PUT|DELETE", "path": "/api/resource", "title": "Endpoint action" }],
  "extra_touches": ["valid_touches_tag"]
}
Rules:
- Use 2-4 concrete domain roles, 2-5 domain entities, 2-5 domain screens, 3-4 domain states with valid transitions between them, 2-6 HTTP endpoints for web_saas/backend_api, and 1-3 integrations.
- Valid extra_touches tags: payment, authn, authz, migration, external_api, inbound_webhook, destructive_write, scheduled_job, file_upload, personal_data, credentials, interactive_ui, route, form_input, user_content, scheduling, time_display, realtime_subscription, config_env.
- Strictly honor negative constraints: if free/local only or no payments is requested, NEVER include payments, subscriptions, billing, or payment touches.`;

export const DOMAIN_SPEC_PROMPT = definePrompt({ id: "domain-spec.system", version: "1.0.0", text: DOMAIN_SPEC_SYSTEM_PROMPT_TEXT });

