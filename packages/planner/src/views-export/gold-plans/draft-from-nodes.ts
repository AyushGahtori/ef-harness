/**
 * The architect's draft as far as the graph holds it. The draft file is a checkpoint and is gone by the time the
 * final documents are written, so what the active nodes say comes first and the draft only fills what they lack.
 */
import type { GoldPlanInput } from "./types.js";

const text = (value: unknown): string => (typeof value === "string" ? value : "");
const record = (value: unknown): Record<string, unknown> => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {});

export function draftWithNodes(input: Pick<GoldPlanInput, "nodes" | "draft">): Record<string, unknown> {
  const nodes = input.nodes.filter((node) => node.status === "active" || node.status === "draft").sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const byRole = (role: string) => nodes.filter((node) => node.fields.arch_role === role);
  const out: Record<string, unknown> = { ...record(input.draft) };
  const put = (key: string, value: unknown): void => {
    if (Array.isArray(value) ? value.length > 0 : value !== undefined && value !== "") out[key] = value;
  };

  put("stack", byRole("stack").map((node) => ({ name: node.title, version: text(node.fields.version), boundary: text(node.fields.boundary) })));
  put("components", byRole("module").map((node) => ({ id: node.id, name: node.title, boundary: text(node.fields.boundary), action: text(node.fields.action) })));
  const [topology] = byRole("topology");
  if (topology && Array.isArray(topology.fields.directories)) put("topology", { directories: topology.fields.directories, packages: topology.fields.packages });
  const [auth] = byRole("auth");
  if (auth) put("auth", { model: auth.fields.model, tenant: auth.fields.tenant, session: auth.fields.session, contract_id: auth.fields.contract_id });
  const conventions = nodes.find((node) => node.id === "arch:conventions");
  if (conventions) {
    const listed = conventions.fields.conventions;
    // A project planned before the list was kept has it only as the start of the node's text.
    put("conventions", Array.isArray(listed) ? listed : [conventions.text.split(" Errors: ")[0]!].filter((line) => !line.startsWith("Errors: ")));
    put("error_envelope", text(conventions.fields.error_envelope));
    put("response_convention", text(conventions.fields.response_convention));
  }
  put("seams", byRole("seam").map((node) => {
    const [, from = "", to = ""] = /^(\S+) to (\S+) via /.exec(node.text) ?? [];
    return { id: node.id, from, to, contract_id: text(node.fields.contract_id) };
  }));
  put("events", byRole("event").map((node) => ({ id: node.id, name: node.title, owner: text(node.fields.owner) })));
  put("rules", nodes.filter((node) => node.kind === "rule" && node.fields.system_rule === true).map((node) => ({ id: node.id, text: node.text, scope_predicate: node.fields.scope_predicate, check_kind: node.fields.check_kind })));
  return out;
}
