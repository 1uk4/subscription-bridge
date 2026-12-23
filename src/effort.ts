export type ThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

/** Provider effort level for a thinking level (`minimal` has no effort equivalent, so `low`). */
export function effortFor(level: Exclude<ThinkingLevel, "off">): "low" | "medium" | "high" | "xhigh" | "max" {
  return level === "minimal" ? "low" : level;
}

/** Default max output tokens for an extraction call. */
export const DEFAULT_MAX_TOKENS = 16_000;
