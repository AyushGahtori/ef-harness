// Fakes shared by the X-Ray tests: a named harnessd double that answers from a table and records every call.
import { ActionForms, type FormApi } from "../../src/server/action-forms.js";
import type { HarnessdClient } from "../../src/server/harnessd/client.js";
import { XrayFlow } from "../../src/server/xray-flow.js";

export interface Call {
  readonly method: string;
  readonly params: Record<string, unknown>;
}

export function FakeHarnessdClient(answers: Record<string, unknown | Error>): { client: HarnessdClient; calls: Call[] } {
  const calls: Call[] = [];
  const client = {
    call: async (method: string, params: Record<string, unknown> = {}) => {
      calls.push({ method, params });
      const answer = answers[method] ?? {};
      if (answer instanceof Error) throw answer;
      return answer;
    },
  };
  return { client: client as unknown as HarnessdClient, calls };
}

export const XRAY = {
  schema: "brownfield-xray@1",
  generatedAtMs: 1_000,
  commitSha: "abc123",
  areas: [
    { name: "checkout", fileCount: 40 },
    { name: "auth", fileCount: 12 },
    { name: "admin", fileCount: 8 },
    { name: "docs", fileCount: 2 },
  ],
  summary: { totalAreas: 4, healthy: 2, degraded: 1, broken: 0, unknown: 1, totalAnomalies: 5 },
};

export function setup(answers: Record<string, unknown | Error>) {
  const { client, calls } = FakeHarnessdClient(answers);
  const created: Array<Record<string, unknown>> = [];
  const says: Array<{ sessionID: string; text: string }> = [];
  const failures: string[] = [];
  const opened: string[] = [];
  const forms = new ActionForms(
    {
      create: async (input) => {
        created.push(input);
        return { id: `form-${String(created.length)}` };
      },
    } satisfies FormApi,
    () => undefined,
    async (_sessionID, text) => {
      failures.push(text);
    },
  );
  const flow = new XrayFlow({
    client,
    forms,
    log: () => undefined,
    say: async (sessionID, text) => {
      says.push({ sessionID, text });
    },
    openPanel: async (panel) => {
      opened.push(panel);
    },
  });
  return { flow, calls, created, says, failures, opened, forms };
}

