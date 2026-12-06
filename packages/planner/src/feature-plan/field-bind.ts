import {
  assertionFieldReads,
  bodyFieldMismatch,
  queryFieldMismatch,
  responseFieldMismatch,
} from "@ef-harness/shared-contracts";

import type { ContractInput } from "./types.js";

export interface BoundCheck {
  readonly checkId: string;
  readonly entryPoint: string;
  readonly assertion: string;
  readonly expected: string;
}

/**
 * A check may read a response, query, or body field only when that route's
 * schema names it. Unknown schemas are not guessed into a plural envelope.
 */
/** Success or error fields the checker will allow for this check, when the route schema is known. */
export function knownResponseFields(check: BoundCheck, contracts: readonly ContractInput[]): readonly string[] | null {
  const contract = matchingContract(check.entryPoint, contracts);
  if (!contract) return null;
  const status = statusOf(check.expected, check.assertion);
  const response = status !== null && status >= 400 ? contract.errorResponse : contract.response;
  return response?.known ? response.fields : null;
}

export function fieldBindIssue(check: BoundCheck, contracts: readonly ContractInput[]): string | null {
  const contract = matchingContract(check.entryPoint, contracts);
  if (!contract) return null;
  const route = routeLabel(contract, check.entryPoint);
  const reads = assertionFieldReads(check.assertion);
  const status = statusOf(check.expected, check.assertion);
  const response = status !== null && status >= 400 ? contract.errorResponse : contract.response;
  if (response?.known) {
    const issue = responseFieldMismatch({
      checkId: check.checkId,
      route,
      reads: reads.response,
      responseFields: response.fields,
    });
    if (issue) return issue;
  }
  if (contract.queryFields) {
    const issue = queryFieldMismatch({
      checkId: check.checkId,
      route,
      reads: reads.query,
      queryFields: contract.queryFields,
    });
    if (issue) return issue;
  }
  if (contract.bodyFields) {
    const issue = bodyFieldMismatch({
      checkId: check.checkId,
      route,
      reads: reads.body,
      bodyFields: contract.bodyFields,
    });
    if (issue) return issue;
  }
  return null;
}

function matchingContract(entryPoint: string, contracts: readonly ContractInput[]): ContractInput | null {
  const hits = contracts.filter((contract) => entryPoint.includes(contract.route) || entryPoint === contract.entryPoint);
  hits.sort((left, right) => right.route.length - left.route.length);
  return hits[0] ?? null;
}

function routeLabel(contract: ContractInput, entryPoint: string): string {
  if (contract.route.startsWith("/")) return contract.route;
  const found = /\/[A-Za-z0-9_./{}:-]+/.exec(entryPoint);
  return found?.[0] ?? contract.route;
}

function statusOf(expected: string, assertion: string): number | null {
  if (/^[1-5]\d{2}$/.test(expected.trim())) return Number(expected.trim());
  const match = /\.toBe\(\s*([1-5]\d{2})\s*\)/.exec(assertion);
  return match?.[1] ? Number(match[1]) : null;
}
