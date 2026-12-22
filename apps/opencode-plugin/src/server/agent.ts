export const PROVIDER_ID = "ef-harness";
export const MODEL_ID = "brain";
export const AGENT_ID = "ef-company";

/** Minimal structural view of the plugin context the registration helpers use. */
export interface RegistrationContext {
  readonly provider: { transform(callback: (editor: ProviderEditor) => void): Promise<unknown> };
  readonly agent: { transform(callback: (editor: AgentEditor) => void): Promise<unknown> };
}
interface ProviderEditor {
  add(input: unknown): void;
}
interface AgentEditor {
  update(id: string, update: (agent: Record<string, unknown>) => void): void;
  default(id: string | undefined): void;
}

export async function registerBrainProvider(ctx: RegistrationContext, packageName: string): Promise<void> {
  await ctx.provider.transform((editor) => {
    editor.add({
      info: { id: PROVIDER_ID, name: "EF Harness", activation: "enabled", package: `aisdk:${packageName}` },
      models: [
        {
          id: MODEL_ID,
          modelID: MODEL_ID,
          providerID: PROVIDER_ID,
          name: "EF Brain",
          capabilities: { tools: true, input: ["text", "image", "pdf"], output: ["text"] },
          variants: [],
          time: { released: 0 },
          cost: [],
          status: "active",
          enabled: true,
          limit: { context: 200_000, output: 32_000 },
        },
      ],
    });
  });
}

/** EF Company: the default primary agent, pinned to the brain model. It may ask questions and nothing else. */
export async function registerEfAgent(ctx: RegistrationContext): Promise<void> {
  await ctx.agent.transform((editor) => {
    editor.update(AGENT_ID, (agent) => {
      agent.name = "EF Company";
      agent.description = "Turns a conversation about a product into a verified build. Answers come from EF Harness, not a language model.";
      agent.mode = "primary";
      agent.model = { providerID: PROVIDER_ID, id: MODEL_ID };
      agent.permissions = [
        { action: "*", resource: "*", effect: "deny" },
        { action: "question", resource: "*", effect: "allow" },
      ];
    });
    editor.default(AGENT_ID);
  });
}
