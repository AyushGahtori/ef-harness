/**
 * M04 multiplies every endpoint by nine HTTP statuses. For a small local app only the statuses that can happen there are
 * kept: the rest become "not applicable", with the reason, and so add no requirement. A larger app keeps them all.
 */

import { type GenerationRun, type RawMatrixCell, type SettledProjectGraph } from "@ef-harness/spec-expansion";
import { AUTH_RE, isSmallLocalApp, ownWords } from "../discovery/topic-signals.js";

/** A small app has this many endpoints at most. */
const SMALL_ENDPOINTS = 12;

const NO_SIGN_IN_RE = /\b(?:no (?:login|log[- ]?in|sign[- ]?(?:in|up)|auth\w*|accounts?|passwords?)(?: wall)?|without (?:a )?(?:login|sign[- ]?in|accounts?|passwords?)|single_role|single_operator|public_anonymous)\b/gi;
const RATE_LIMIT_RE = /\b(?:rate[- ]?limit\w*|throttl\w*|brute[- ]?force|spam)\b/i;

const SIGN_IN_OPTION_RE = /\b(?:rbac|owner_only|owner_and_admin|magic_link|oauth_sso|mfa_required|short_session|stay_signed_in|logout_all)\b/;

export function hasSignIn(said: string): boolean {
  return SIGN_IN_OPTION_RE.test(said) || AUTH_RE.test(ownWords(said).replace(NO_SIGN_IN_RE, " "));
}

export function pruneUnreachableStatuses(run: GenerationRun, graph: SettledProjectGraph, said: string): GenerationRun {
  const endpoints = new Map(graph.nodes.filter((node) => node.kind === "endpoint").map((node) => [node.nodeId, node]));
  if (endpoints.size > SMALL_ENDPOINTS || !isSmallLocalApp(said)) return run;
  const signIn = hasSignIn(said);
  const rateLimited = RATE_LIMIT_RE.test(said);
  const unauthenticated = new Set(
    graph.nodes.filter((node) => node.kind === "role" && node.attrs["unauthenticated"] === true).map((node) => node.nodeId),
  );
  const someoneElse = graph.nodes.some((node) => node.kind === "role" && !unauthenticated.has(node.nodeId));

  const impossible = (cell: RawMatrixCell): string | null => {
    const status = cell.axisB.split("/").at(-1) === "201" ? "200/201" : cell.axisB.split("/").at(-1)!;
    const endpoint = [...endpoints.keys()].find((id) => cell.axisB.includes(`${id}/`));
    const attrs = endpoint === undefined ? undefined : endpoints.get(endpoint)!.attrs;
    const writes = String(attrs?.["method"] ?? "GET") !== "GET";
    const oneRecord = /[:{]\w+/.test(String(attrs?.["path"] ?? ""));
    // With no sign-in there is one kind of caller: the same requirement is not written twice, and none is turned away.
    if (!signIn && someoneElse && unauthenticated.has(cell.axisA)) return "no_sign_in_one_kind_of_caller";
    if (!signIn && (status === "401" || status === "403")) return "no_sign_in";
    if (status === "400" && !writes) return "no_input_to_reject";
    if (status === "404" && !oneRecord) return "no_single_record_to_miss";
    if (status === "409" && !(writes && oneRecord)) return "no_record_to_clash_with";
    if (status === "422") return "invalid_input_is_400";
    if (status === "429" && !rateLimited) return "no_rate_limit_asked_for";
    return null;
  };

  return {
    ...run,
    rawCells: run.rawCells.map((cell) => {
      if (cell.matrixId !== "M04" || cell.notApplicable) return cell;
      const reason = impossible(cell);
      if (reason === null) return cell;
      return {
        ...cell,
        outcome: "not_applicable",
        reason,
        notApplicable: true,
        forceException: false,
        ruleText: null,
        signature: `not_applicable|${reason}`,
      };
    }),
  };
}
