/**
 * The toolkit the host hands a plug-in as `ctx.kit` (one frozen instance per process). Declared structurally, copied from the
 * host's provider README, so this package imports no host packages; the host's own classes and wrappers arrive at run time.
 */
export interface PluginKit {
  errors: {
    LlmInfraError: new (message: string, options?: { cause?: unknown }) => Error;
    OutputTruncatedError: new (model: string, maxTokens: number, outputLength: number) => Error;
  };
  guardStreams<T extends object>(provider: T): T;
  withRoundRetry: (...args: any[]) => any;
  rewriteTurnLimit: (...args: any[]) => any; // wraps a `query` function with a `maxTurns` option
  continuePrompt: string;
}

/** What a provider factory is handed (the host's plug-in context). */
export interface PluginContext {
  cwd: string;
  env: Record<string, string>;
  kit: PluginKit;
  seams?: Record<string, unknown>;
}
