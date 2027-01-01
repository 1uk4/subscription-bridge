import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { readLimits } from "../src/limits.js";

const EMAIL = "owner@example.com";
const ORG = "org-uuid-1";
const env = { HOME: "/home/wolf", PATH: "/bin", USER: "wolf", CLAUDE_CODE_OAUTH_TOKEN: "oauth-secret", ANTHROPIC_API_KEY: "sk-secret", ANTHROPIC_AUTH_TOKEN: "auth-secret" };
const win = (utilization: number | null, resets_at: string | null, utilization_precise?: number) => ({ utilization, resets_at, utilization_precise });

const usage = {
  subscription_type: "max",
  rate_limits_available: true,
  rate_limits: {
    five_hour: win(12, "2026-12-30T15:00:00Z", 12.4),
    seven_day: win(null, null),
    seven_day_opus: null,
    seven_day_sonnet: win(140, "2027-01-04T00:00:00+00:00"),
    model_scoped: [
      { display_name: "Fable", ...win(100, "not a date", 99.6) },
      { display_name: "Sonnet", ...win(1, null) },
      { display_name: "", ...win(1, null) },
    ],
    something_new: { x: 1 },
  },
};

function fake(over: Record<string, unknown> = {}) {
  const state: { args?: any; closed: number } = { closed: 0 };
  const query = (args: any) => {
    state.args = args;
    return {
      async *[Symbol.asyncIterator]() {},
      usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: async () => usage,
      initializationResult: async () => ({ stored_login_organization_uuid: ORG }),
      accountInfo: async () => ({ email: EMAIL, organization: `${EMAIL}'s Organization` }),
      close: () => void state.closed++,
      ...over,
    };
  };
  return { state, query };
}
const read = (query: any, timeoutMs?: number) => readLimits({ env }, { query, timeoutMs });
const unavailable = [{ provider: "anthropic", providerLabel: "Anthropic", plan: null, status: "unavailable", readAt: expect.any(String), limits: [] }];

describe("readLimits", () => {
  it("maps the usage windows to short, clamped limits and ends the child", async () => {
    const { state, query } = fake();
    const out = await read(query);
    expect(out).toEqual([
      {
        provider: "anthropic",
        providerLabel: "Anthropic",
        account: createHash("sha256").update(`anthropic:${ORG}${EMAIL}`).digest("hex").slice(0, 16),
        plan: "max",
        status: "ok",
        readAt: expect.any(String),
        limits: [
          { id: "five_hour", label: "5 hours", usedPercent: 12.4, startsAt: "2026-12-30T10:00:00.000Z", resetsAt: "2026-12-30T15:00:00.000Z" },
          { id: "seven_day", label: "Week", usedPercent: null, startsAt: null, resetsAt: null },
          { id: "seven_day_sonnet", label: "Sonnet", usedPercent: 100, startsAt: "2026-12-28T00:00:00.000Z", resetsAt: "2027-01-04T00:00:00.000Z" },
          { id: "model:fable", label: "Fable", usedPercent: 100, startsAt: null, resetsAt: null },
        ],
      },
    ]);
    expect(state.closed).toBe(1);
    expect(JSON.stringify(out)).not.toContain("@");
  });

  it("keeps the token and API credentials away from the child", async () => {
    const { state, query } = fake();
    await read(query);
    const child = state.args.options.env;
    expect(child).toMatchObject({ HOME: "/home/wolf", PATH: "/bin", USER: "wolf" });
    for (const name of ["CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"]) expect(child).not.toHaveProperty(name);
    expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBe("oauth-secret");
  });

  it("omits the account when the organisation or email is missing", async () => {
    for (const over of [{ initializationResult: async () => ({}) }, { accountInfo: async () => ({}) }]) {
      const [reading] = await read(fake(over).query);
      expect(reading).toMatchObject({ status: "ok" });
      expect(reading).not.toHaveProperty("account");
    }
  });

  const method = "usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET";
  it.each([
    ["the method is missing", { [method]: undefined }],
    ["limits do not apply", { [method]: async () => ({ subscription_type: null, rate_limits_available: false, rate_limits: null }) }],
    ["the call throws", { [method]: async () => Promise.reject(new Error(EMAIL)) }],
    ["the call never answers", { [method]: () => new Promise(() => {}) }],
  ])("reports unavailable and ends the child when %s", async (_why, over) => {
    const { state, query } = fake(over);
    expect(await read(query, 50)).toEqual(unavailable);
    expect(state.closed).toBe(1);
  });
});
