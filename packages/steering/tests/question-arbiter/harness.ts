import { afterEach, expect } from "vitest";
import {
  MemoryOwnerDirectory,
  MemoryRoleMailbox,
  openQuestionArbiter,
  type QuestionArbiterRuntime,
  type QuestionKind,
  type WorkerQuestionRequest,
} from "../../src/question-arbiter/index.js";

// Both databases are in memory: a file database costs 1 to 2.5 s to create on Windows (fsync), and no test here reopens one.
const openRuntimes: QuestionArbiterRuntime[] = [];

export function openArbiter(now: () => number = () => 0): QuestionArbiterRuntime {
  const runtime = openQuestionArbiter({
    stateDbPath: ":memory:",
    telemetryDbPath: ":memory:",
    now,
  });
  openRuntimes.push(runtime);
  return runtime;
}

afterEach(() => {
  while (openRuntimes.length > 0) openRuntimes.pop()?.close();
});

export function request(overrides: Partial<WorkerQuestionRequest> & Pick<WorkerQuestionRequest, "text" | "waitingTaskId">): WorkerQuestionRequest {
  return {
    buildId: "build-1",
    workerId: `worker-${overrides.waitingTaskId}`,
    waitingRole: "worker",
    kind: "product",
    ...overrides,
  };
}

export function ownersOf(runtime: QuestionArbiterRuntime): MemoryOwnerDirectory {
  expect(runtime.owners).toBeInstanceOf(MemoryOwnerDirectory);
  return runtime.owners as MemoryOwnerDirectory;
}

export function mailboxOf(runtime: QuestionArbiterRuntime): MemoryRoleMailbox {
  expect(runtime.mailbox).toBeInstanceOf(MemoryRoleMailbox);
  return runtime.mailbox as MemoryRoleMailbox;
}

export function submitKind(runtime: QuestionArbiterRuntime, kind: QuestionKind, taskId: string): void {
  runtime.filter.intercept(
    request({
      text: `Question for ${kind} ${taskId}`,
      waitingTaskId: taskId,
      kind,
    }),
  );
}
