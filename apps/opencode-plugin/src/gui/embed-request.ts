import { PANELS } from "../rpc.js";

/** What the window asks the main part for: one EF surface of one project, in OpenCode's light or dark mode. */
export interface EmbedRequest {
  readonly panel: string;
  readonly projectId: string | null;
  readonly theme: "light" | "dark";
}

/** The query an embedded page loads with; `apps/renderer/src/app/embed.ts` `parseEmbedParams` reads it. */
export function embedQuery(request: EmbedRequest): string {
  const query = new URLSearchParams({ embed: "1", tab: request.panel });
  if (request.projectId !== null) query.set("project", request.projectId);
  query.set("theme", request.theme);
  return query.toString();
}

export const PROJECT_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

/** Refuses a panel or project id the renderer would not accept, before any page is created for it. */
export function checkRequest(request: EmbedRequest): EmbedRequest {
  if (!(PANELS as readonly string[]).includes(request.panel)) throw new Error(`unknown EF panel: ${request.panel}`);
  if (request.projectId !== null && !PROJECT_ID.test(request.projectId)) throw new Error("invalid EF project id");
  return request;
}
