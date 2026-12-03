import { filesForTask } from "./foundation-files.js";
import type { Phase0TaskWorker, TaskExecution, TaskExecutionContext } from "./ports.js";

export class DefaultPhase0Worker implements Phase0TaskWorker {
  constructor(private readonly stackOverview?: string) {}

  async execute(context: TaskExecutionContext): Promise<TaskExecution> {
    return {
      files: { ...filesForTask(context.task.id, context.projectKind, this.stackOverview) },
      dependencyIntents: context.task.dependencyIntents ?? [],
      attemptedCommands: [],
    };
  }
}
