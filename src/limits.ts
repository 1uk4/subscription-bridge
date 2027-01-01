/**
 * The host's optional `limits` hook: the subscription's plan limits, read from the Agent SDK's experimental `/usage` data.
 * No prompt is sent, so no model tokens are spent. The child gets neither the login token nor an API key (the CLI reports no
 * plan limits with either), so it reads with this machine's own Claude Code login.
 */
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { claudeChildEnv, loadQuery } from "./adapter.js";

export interface PlanLimit {
  id: string;
  label: string;
  usedPercent: number | null;
  startsAt: string | null;
  resetsAt: string | null;
}

/** The host's LimitReading; it rejects the whole reading on one invalid value. */
export interface LimitReading {
  provider: string;
  providerLabel: string;
  account?: string;
  plan: string | null;
  status: "ok" | "unavailable";
  readAt: string;
  limits: PlanLimit[];
}

/** Below the host's 20 s, so a slow read ends here and the child is closed. */
const TIMEOUT_MS = 18_000;
const HOUR = 3_600_000;
const FIVE_HOURS = 5 * HOUR;
const WEEK = 7 * 24 * HOUR;
const WINDOWS = [
  ["five_hour", "5 hours", FIVE_HOURS],
  ["seven_day", "Week", WEEK],
  ["seven_day_opus", "Opus", WEEK],
  ["seven_day_sonnet", "Sonnet", WEEK],
] as const;

const text = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim().slice(0, 200) : null);

function toLimit(id: string, label: string, length: number, window: any): PlanLimit {
  // A blocked account can read just under 100 on the precise value.
  const used = window.utilization >= 100 ? window.utilization : (window.utilization_precise ?? window.utilization);
  const reset = typeof window.resets_at === "string" ? Date.parse(window.resets_at) : NaN;
  const valid = Number.isFinite(reset);
  return {
    id: id.slice(0, 200),
    label,
    usedPercent: Number.isFinite(used) ? Math.min(100, Math.max(0, used)) : null,
    startsAt: valid ? new Date(reset - length).toISOString() : null,
    resetsAt: valid ? new Date(reset).toISOString() : null,
  };
}

function toLimits(rateLimits: any): PlanLimit[] {
  const out = WINDOWS.flatMap(([id, label, length]) => (rateLimits[id] ? [toLimit(id, label, length, rateLimits[id])] : []));
  for (const model of Array.isArray(rateLimits.model_scoped) ? rateLimits.model_scoped : []) {
    const label = text(model?.display_name);
    // A model already listed from its own window is not listed twice.
    if (!label || out.some((l) => l.label.toLowerCase() === label.toLowerCase())) continue;
    out.push(toLimit(`model:${label.toLowerCase().replace(/\s+/g, "-")}`, label, WEEK, model));
  }
  return out.slice(0, 32);
}

/** Opaque and computed in memory only: the organisation UUID and email never leave this function. */
async function accountId(q: any): Promise<string | undefined> {
  try {
    const [init, info] = await Promise.all([q.initializationResult(), q.accountInfo()]);
    const org = init?.stored_login_organization_uuid;
    if (!org || !info?.email) return undefined;
    return createHash("sha256").update(`anthropic:${org}${info.email}`).digest("hex").slice(0, 16);
  } catch {
    return undefined;
  }
}

export async function readLimits(
  ctx: { env: Record<string, string | undefined> },
  seams: { query?: (args: any) => any; timeoutMs?: number } = {},
): Promise<LimitReading[]> {
  const reading = (status: LimitReading["status"], plan: string | null, limits: PlanLimit[], account?: string): LimitReading[] => [
    { provider: "anthropic", providerLabel: "Anthropic", ...(account ? { account } : {}), plan, status, readAt: new Date().toISOString(), limits },
  ];
  const { CLAUDE_CODE_OAUTH_TOKEN: _login, ...env } = claudeChildEnv(ctx.env);

  let q: any;
  let done = false;
  let endInput = () => {};
  const inputEnded = new Promise<void>((resolve) => (endInput = resolve));
  // Streaming input that never yields: the CLI starts and answers control requests without a turn.
  async function* noPrompt(): AsyncGenerator<never> {
    await inputEnded;
  }

  const read = async (): Promise<LimitReading[]> => {
    const query: (args: any) => any = seams.query ?? ((await loadQuery()) as never);
    if (done) return reading("unavailable", null, []);
    q = query({
      prompt: noPrompt(),
      options: {
        env,
        cwd: tmpdir(),
        tools: [],
        skills: [],
        settingSources: [],
        settings: { autoMemoryEnabled: false },
        strictMcpConfig: true,
        persistSession: false,
        maxTurns: 1,
      },
    });
    void (async () => {
      for await (const _ of q);
    })().catch(() => {});
    const [usage, account] = await Promise.all([q.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true }), accountId(q)]);
    if (!usage?.rate_limits_available || !usage.rate_limits) return reading("unavailable", null, []);
    return reading("ok", text(usage.subscription_type), toLimits(usage.rate_limits), account);
  };

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      read(),
      new Promise<LimitReading[]>((resolve) => (timer = setTimeout(() => resolve(reading("unavailable", null, [])), seams.timeoutMs ?? TIMEOUT_MS))),
    ]);
  } catch {
    // The error is dropped: it may hold account details.
    return reading("unavailable", null, []);
  } finally {
    done = true;
    clearTimeout(timer);
    endInput();
    try {
      q?.close?.();
    } catch {
      /* already gone */
    }
  }
}
