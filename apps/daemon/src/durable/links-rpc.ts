import type { EfLinkRecord, GlobalBrokerDb } from "@ef-harness/db";
import { z } from "zod";

const roleSchema = z.enum(["primary", "thread", "gateway"]);

export const LinksPutParamsSchema = z.object({
  opencodeProjectId: z.string().min(1).max(512),
  opencodeSessionId: z.string().min(1).max(512),
  efProjectId: z.string().min(1).max(512),
  workItemId: z.string().min(1).max(512).nullish(),
  role: roleSchema.default("primary"),
  replace: z.boolean().optional(),
});

export const LinksGetParamsSchema = z.object({
  opencodeSessionId: z.string().min(1).optional(),
  opencodeProjectId: z.string().min(1).optional(),
  efProjectId: z.string().min(1).optional(),
  role: roleSchema.optional(),
});

export interface LinksPutResult {
  readonly status: "created" | "unchanged" | "conflict" | "replaced";
  /** The link now stored for this session and role (for a conflict, the one that blocked the write). */
  readonly link: EfLinkRecord | null;
}

/** `links.put` never overwrites a different link unless the caller passes `replace: true`. */
export function linksPut(broker: GlobalBrokerDb, params: unknown): LinksPutResult {
  const parsed = LinksPutParamsSchema.parse(params);
  const status = broker.putEfLink(
    {
      opencodeProjectId: parsed.opencodeProjectId,
      opencodeSessionId: parsed.opencodeSessionId,
      efProjectId: parsed.efProjectId,
      workItemId: parsed.workItemId ?? null,
      role: parsed.role,
    },
    parsed.replace === true ? { replace: true } : {},
  );
  const link =
    broker.getEfLinks({ opencodeSessionId: parsed.opencodeSessionId, role: parsed.role })[0] ?? null;
  return { status, link };
}

export const LinksDeleteParamsSchema = z
  .object({
    opencodeSessionId: z.string().min(1).optional(),
    efProjectId: z.string().min(1).optional(),
    role: roleSchema.optional(),
  })
  .refine(
    (value) => value.opencodeSessionId !== undefined || value.efProjectId !== undefined || value.role !== undefined,
    { message: "links.delete requires at least one filter" },
  );

export function linksDelete(broker: GlobalBrokerDb, params: unknown): { readonly deleted: number } {
  const parsed = LinksDeleteParamsSchema.parse(params ?? {});
  return {
    deleted: broker.deleteEfLink({
      ...(parsed.opencodeSessionId !== undefined ? { opencodeSessionId: parsed.opencodeSessionId } : {}),
      ...(parsed.efProjectId !== undefined ? { efProjectId: parsed.efProjectId } : {}),
      ...(parsed.role !== undefined ? { role: parsed.role } : {}),
    }),
  };
}

export function linksGet(broker: GlobalBrokerDb, params: unknown): { readonly links: readonly EfLinkRecord[] } {
  const parsed = LinksGetParamsSchema.parse(params ?? {});
  return {
    links: broker.getEfLinks({
      ...(parsed.opencodeSessionId !== undefined ? { opencodeSessionId: parsed.opencodeSessionId } : {}),
      ...(parsed.opencodeProjectId !== undefined ? { opencodeProjectId: parsed.opencodeProjectId } : {}),
      ...(parsed.efProjectId !== undefined ? { efProjectId: parsed.efProjectId } : {}),
      ...(parsed.role !== undefined ? { role: parsed.role } : {}),
    }),
  };
}
