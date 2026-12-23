import type { z } from "zod";
import type { ThinkingLevel } from "./effort.js";

export interface ExtractOptions {
  system: string;
  prompt: string;
  model: string;
  thinking?: ThinkingLevel;
  temperature?: number;
  maxTokens?: number;
  maxRetries?: number;
  signal?: AbortSignal;
}

export interface UsageRecord {
  step: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  costUsd?: number;
  timestamp: string;
}

/** The host's engine-adapter interface. */
export interface KnowledgeAdapter {
  extract<T>(schema: z.ZodType<T>, options: ExtractOptions): Promise<{ data: T; usage: UsageRecord }>;
}
