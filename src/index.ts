import { ClaudeAgentSdkAdapter, warmClaudeAgentSdk } from "./adapter.js";
import type { PluginContext, PluginKit } from "./kit.js";
import { readLimits } from "./limits.js";
import { PROVIDER_ID, claudeStatelessModels, makeStatelessFactory } from "./provider.js";

export { PROVIDER_ID };

const factory = makeStatelessFactory(PROVIDER_ID);

export default {
  apiVersion: 1 as const,
  createProvider: (ctx: PluginContext) => factory(ctx),
  createEngineAdapter: ({ kit, env }: { env: Record<string, string>; kit: PluginKit; config?: unknown }) => new ClaudeAgentSdkAdapter({ kit, env }),
  models: (ctx: PluginContext) => claudeStatelessModels(ctx, PROVIDER_ID),
  /** One picker entry; no price (a login token, not metered per token). */
  catalog: (ctx: PluginContext) => [
    {
      provider: PROVIDER_ID,
      label: "Claude (subscription)",
      models: claudeStatelessModels(ctx, PROVIDER_ID).map((m) => ({
        id: m.id,
        label: m.name,
        hint: m.reasoning ? "Extended thinking" : "No extended thinking",
        contextWindow: m.contextWindow,
      })),
    },
  ],
  limitsProvider: { provider: "anthropic", providerLabel: "Anthropic" },
  /** Plan limits of this machine's Claude Code login; see limits.ts. */
  limits: (ctx: { env: Record<string, string> }) => readLimits(ctx),
  warm: async (_ctx: { env: Record<string, string> }) => warmClaudeAgentSdk(),
};
