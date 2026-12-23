import type { PluginKit } from "../src/kit.js";

class LlmInfraError extends Error {}
class OutputTruncatedError extends Error {
  constructor(
    readonly model: string,
    readonly maxTokens: number,
    readonly outputLength: number,
  ) {
    super(`truncated ${model}`);
  }
}
/** A stand-in for the host toolkit: identity wrappers and local error classes. */
export const fakeKit: PluginKit = {
  errors: { LlmInfraError, OutputTruncatedError },
  guardStreams: (p) => p,
  withRoundRetry: (s) => s as never,
  rewriteTurnLimit: (q) => q,
  continuePrompt: "CONTINUE",
};
