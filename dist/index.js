// src/json-extract.ts
import { z } from "zod";
function extractJSON(text2) {
  const trimmed = text2.trim();
  const direct = tryParse(trimmed);
  if (direct !== void 0) return direct;
  const matchedFence = trimmed.match(/```(?:json|JSON)?\s*\n?([\s\S]*)\n?```\s*$/);
  if (matchedFence) {
    const inner = tryParse(matchedFence[1].trim());
    if (inner !== void 0) return inner;
  }
  let stripped = trimmed.replace(/^```(?:json|JSON)?\s*\n?/, "").replace(/\n?```\s*$/, "");
  if (stripped !== trimmed) {
    const peeled = tryParse(stripped.trim());
    if (peeled !== void 0) return peeled;
  } else {
    stripped = trimmed;
  }
  const braced = scanBalancedJson(stripped);
  if (braced !== void 0) return braced;
  return null;
}
function tryParse(s) {
  try {
    return JSON.parse(s);
  } catch {
    return void 0;
  }
}
function scanBalancedJson(s) {
  const braceStart = s.indexOf("{");
  const bracketStart = s.indexOf("[");
  const start = braceStart >= 0 && (bracketStart < 0 || braceStart < bracketStart) ? braceStart : bracketStart;
  if (start < 0) return void 0;
  const open = s[start];
  const close = open === "{" ? "}" : "]";
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < s.length; i++) {
    const c = s[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') {
      inStr = true;
      continue;
    }
    if (c === open) depth++;
    else if (c === close) {
      depth--;
      if (depth === 0) return tryParse(s.slice(start, i + 1));
    }
  }
  return void 0;
}
function describeSchema(schema) {
  if (schema instanceof z.ZodObject) {
    return JSON.stringify(describeShape(schema.def.shape), null, 2);
  }
  return "(structured JSON object \u2014 see system prompt for field details)";
}
function describeShape(shape) {
  const result = {};
  for (const [key, value] of Object.entries(shape)) {
    result[key] = describeZodType(value);
  }
  return result;
}
function describeZodType(zodType) {
  const def = zodType?.def;
  if (!def) return "unknown";
  const description = zodType.description;
  switch (def.type) {
    case "string":
      return description ?? "string";
    case "number":
      return description ?? "number";
    case "boolean":
      return description ?? "boolean";
    case "enum":
      return `enum: ${JSON.stringify(Object.values(def.entries))}`;
    case "array":
      return `array of ${describeZodType(def.element)}`;
    case "optional":
      return `(optional) ${describeZodType(def.innerType)}`;
    case "nullable":
      return `(nullable) ${describeZodType(def.innerType)}`;
    case "default":
      return `${describeZodType(def.innerType)} (default: ${JSON.stringify(def.defaultValue)})`;
    case "object":
      return JSON.stringify(describeShape(def.shape));
    default:
      return description ?? def.type ?? "unknown";
  }
}
function buildSystemWithSchema(system, schema) {
  return [
    system,
    "",
    "You MUST respond with valid JSON that matches this schema exactly.",
    "Do not include any text before or after the JSON.",
    "Do not wrap the JSON in markdown code fences.",
    "",
    "Schema (Zod description):",
    describeSchema(schema)
  ].join("\n");
}

// src/adapter.ts
import { createRequire } from "node:module";
import { realpathSync } from "node:fs";
import * as path from "node:path";
import { pathToFileURL } from "node:url";

// src/effort.ts
function effortFor(level) {
  return level === "minimal" ? "low" : level;
}
var DEFAULT_MAX_TOKENS = 16e3;

// src/adapter.ts
var CC_CHILD_ENV = {
  ENABLE_CLAUDEAI_MCP_SERVERS: "0",
  DISABLE_AUTO_COMPACT: "1"
};
function claudeChildEnv(env = process.env, maxTokens) {
  const { ANTHROPIC_API_KEY: _key, ANTHROPIC_AUTH_TOKEN: _token, ...rest } = env;
  return { ...rest, ...CC_CHILD_ENV, ...maxTokens ? { CLAUDE_CODE_MAX_OUTPUT_TOKENS: String(maxTokens) } : {} };
}
var INFRA_ASSISTANT_ERRORS = /* @__PURE__ */ new Set([
  "authentication_failed",
  "oauth_org_not_allowed",
  "account_on_hold",
  "verification_required",
  "billing_error",
  "rate_limit",
  "overloaded",
  "server_error",
  "cloud_credential_error",
  "model_not_found"
]);
var INFRA_RESULT_TEXT = /usage limit|hit your (session |weekly |usage )?limit|limit reached|limit will reset|rate.?limit|overloaded|\/login|oauth|token (has )?expired|invalid api key|authentication|credit balance|\b(401|403|429|500|502|503|529)\b/i;
function isSdkInfraFailure(info) {
  if (info.assistantError && INFRA_ASSISTANT_ERRORS.has(info.assistantError)) return true;
  const s = info.apiStatus;
  if (typeof s === "number" && (s === 401 || s === 403 || s === 408 || s === 429 || s >= 500)) return true;
  return INFRA_RESULT_TEXT.test(info.text ?? "");
}
var CLAUDE_MD_EXCLUDES = ["**/CLAUDE.md", "**/AGENTS.md", "**/.claude/rules/**"];
var cachedQuery = null;
var sdkImporter;
function loadQuery() {
  if (cachedQuery) return cachedQuery;
  const p = loadQueryUncached();
  cachedQuery = p;
  p.catch(() => {
    if (cachedQuery === p) cachedQuery = null;
  });
  return p;
}
async function warmClaudeAgentSdk() {
  await loadQuery();
}
async function loadQueryUncached() {
  const doImport = (s) => sdkImporter ? sdkImporter(s) : import(s);
  const specifier = SDK_SPECIFIER;
  let mod;
  try {
    mod = await doImport(specifier);
  } catch (err) {
    const found = findSdkUrl(specifier);
    if (!found) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(
        `claude-agent-sdk provider selected but ${specifier} could not be loaded (${msg}). Tried: ${sdkAnchors().join(", ")}. Install it (npm i -g ${specifier}) or use transport: api.`
      );
    }
    console.warn(`[claude-agent-sdk] plain import failed; loading SDK from ${found}`);
    try {
      mod = await doImport(found);
    } catch (err2) {
      const first = err instanceof Error ? err.message : String(err);
      const second = err2 instanceof Error ? err2.message : String(err2);
      throw new Error(
        `claude-agent-sdk provider selected but ${specifier} was found at ${found} and failed to load (${second}); plain import had failed with (${first}).`
      );
    }
  }
  const query = mod.query ?? mod.default?.query;
  if (typeof query !== "function") {
    throw new Error("@anthropic-ai/claude-agent-sdk loaded but did not export query().");
  }
  return query;
}
var SDK_SPECIFIER = "@anthropic-ai/claude-agent-sdk";
function sdkAnchors(src = {}) {
  const out = [];
  const add = (d) => {
    if (d && !out.includes(d)) out.push(d);
  };
  const entry = "argv1" in src ? src.argv1 : process.argv[1];
  if (entry) {
    try {
      add(path.dirname(realpathSync(entry)));
    } catch {
      add(path.dirname(entry));
    }
  }
  for (const d of (src.nodePath ?? process.env.NODE_PATH ?? "").split(path.delimiter)) {
    if (d) add(path.dirname(d));
  }
  add(path.join(path.dirname(src.execPath ?? process.execPath), "..", "lib"));
  add(src.cwd ?? process.cwd());
  return out;
}
function findSdkUrl(specifier, anchors = sdkAnchors()) {
  for (const anchor of anchors) {
    try {
      const resolved = createRequire(path.join(anchor, "noop.js")).resolve(specifier);
      return pathToFileURL(resolved).href;
    } catch {
    }
  }
  return void 0;
}
var ClaudeAgentSdkAdapter = class {
  pathToClaudeCodeExecutable;
  executable;
  injectedQuery;
  errors;
  env;
  constructor(options) {
    this.errors = options.kit.errors;
    this.env = options.env ?? process.env;
    this.injectedQuery = options.query;
    this.pathToClaudeCodeExecutable = options.pathToClaudeCodeExecutable;
    this.executable = options.executable;
  }
  async extract(schema, options) {
    const query = this.injectedQuery ?? await loadQuery();
    const maxRetries = options.maxRetries ?? 2;
    const systemWithSchema = buildSystemWithSchema(options.system, schema);
    let lastError = null;
    let totalInput = 0;
    let totalOutput = 0;
    let totalCacheRead = 0;
    let totalCacheWrite = 0;
    let totalCost = 0;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      options.signal?.throwIfAborted();
      const prompt = attempt === 0 ? options.prompt : [
        options.prompt,
        "",
        "Your previous response did not match the required schema.",
        "Validation error:",
        lastError?.message ?? "Unknown error",
        "",
        "Please try again. Respond with valid JSON only."
      ].join("\n");
      const { text: text2, inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, costUsd, resultError, infraFailure, truncated } = await this.runQuery(
        query,
        systemWithSchema,
        prompt,
        options
      );
      totalInput += inputTokens;
      totalOutput += outputTokens;
      totalCacheRead += cacheReadTokens;
      totalCacheWrite += cacheWriteTokens;
      totalCost += costUsd;
      if (truncated) {
        throw new this.errors.OutputTruncatedError(options.model, options.maxTokens ?? DEFAULT_MAX_TOKENS, text2.length);
      }
      if (resultError && infraFailure) {
        throw new this.errors.LlmInfraError(`claude-agent-sdk: ${resultError}`);
      }
      if (resultError) {
        lastError = new Error(resultError);
        continue;
      }
      const json = extractJSON(text2);
      if (json === null) {
        lastError = new Error(`Could not extract JSON from response: ${text2.slice(0, 200)}`);
        continue;
      }
      const result = schema.safeParse(json);
      if (result.success) {
        return {
          data: result.data,
          usage: {
            step: "",
            // Filled in by the caller
            model: options.model,
            inputTokens: totalInput,
            outputTokens: totalOutput,
            cacheReadTokens: totalCacheRead,
            cacheWriteTokens: totalCacheWrite,
            costUsd: totalCost,
            timestamp: (/* @__PURE__ */ new Date()).toISOString()
          }
        };
      }
      lastError = new Error(result.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
    }
    throw new Error(`Failed to extract valid output after ${maxRetries + 1} attempts. Last error: ${lastError?.message}`);
  }
  async runQuery(query, systemPrompt, prompt, options) {
    const abortController = new AbortController();
    const onAbort = () => abortController.abort(options.signal?.reason);
    if (options.signal?.aborted) onAbort();
    else options.signal?.addEventListener("abort", onAbort, { once: true });
    const sdkQuery = query({
      prompt,
      options: {
        abortController,
        cwd: process.cwd(),
        env: claudeChildEnv(this.env, options.maxTokens),
        // A plain string systemPrompt is a *custom* prompt — no coding-agent
        // preset, which is what we want for pure extraction.
        systemPrompt,
        model: options.model,
        ...sdkThinkingOptions(options.thinking),
        maxTurns: 1,
        tools: [],
        skills: [],
        strictMcpConfig: true,
        persistSession: false,
        settingSources: [],
        settings: { autoMemoryEnabled: false, claudeMdExcludes: CLAUDE_MD_EXCLUDES },
        ...this.pathToClaudeCodeExecutable ? { pathToClaudeCodeExecutable: this.pathToClaudeCodeExecutable } : {},
        ...this.executable ? { executable: this.executable } : {}
      }
    });
    let assistantText = "";
    let finalText = "";
    let resultError;
    let inputTokens = 0;
    let outputTokens = 0;
    let cacheReadTokens = 0;
    let cacheWriteTokens = 0;
    let costUsd = 0;
    let assistantError;
    let apiStatus;
    let truncated = false;
    try {
      for await (const message of sdkQuery) {
        if (message.type === "assistant") {
          if (typeof message.error === "string") assistantError = message.error;
          if (message.error === "max_output_tokens" || message.message?.stop_reason === "max_tokens") truncated = true;
          for (const block of message.message?.content ?? []) {
            if (block.type === "text" && typeof block.text === "string") {
              assistantText += block.text;
            }
          }
        } else if (message.type === "result") {
          const usage = message.usage ?? {};
          inputTokens = usage.input_tokens ?? 0;
          outputTokens = usage.output_tokens ?? 0;
          cacheReadTokens = usage.cache_read_input_tokens ?? 0;
          cacheWriteTokens = usage.cache_creation_input_tokens ?? 0;
          costUsd = typeof message.total_cost_usd === "number" ? message.total_cost_usd : 0;
          if (message.stop_reason === "max_tokens") truncated = true;
          apiStatus = message.api_error_status;
          if (message.subtype === "success" && !message.is_error) {
            finalText = message.result || assistantText;
          } else {
            const errs = Array.isArray(message.errors) ? message.errors.join("; ") : message.errors;
            resultError = message.result || errs || `claude-agent-sdk query failed (${message.subtype ?? "unknown"})`;
          }
        }
      }
    } catch (err) {
      if (options.signal?.aborted) throw err;
      throw err instanceof this.errors.LlmInfraError ? err : new this.errors.LlmInfraError(`claude-agent-sdk: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
    } finally {
      options.signal?.removeEventListener("abort", onAbort);
    }
    options.signal?.throwIfAborted();
    return {
      text: finalText || assistantText,
      inputTokens,
      outputTokens,
      cacheReadTokens,
      cacheWriteTokens,
      costUsd,
      resultError,
      truncated,
      infraFailure: resultError ? isSdkInfraFailure({ assistantError, apiStatus, text: String(resultError) }) : void 0
    };
  }
};
function sdkThinkingOptions(level) {
  if (!level) return {};
  if (level === "off") return { thinking: { type: "disabled" } };
  return { thinking: { type: "adaptive" }, effort: effortFor(level) };
}

// src/limits.ts
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
var TIMEOUT_MS = 18e3;
var HOUR = 36e5;
var FIVE_HOURS = 5 * HOUR;
var WEEK = 7 * 24 * HOUR;
var WINDOWS = [
  ["five_hour", "5 hours", FIVE_HOURS],
  ["seven_day", "Week", WEEK],
  ["seven_day_opus", "Opus", WEEK],
  ["seven_day_sonnet", "Sonnet", WEEK]
];
var text = (v) => typeof v === "string" && v.trim() ? v.trim().slice(0, 200) : null;
function toLimit(id, label, length, window) {
  const used = window.utilization >= 100 ? window.utilization : window.utilization_precise ?? window.utilization;
  const reset = typeof window.resets_at === "string" ? Date.parse(window.resets_at) : NaN;
  const valid = Number.isFinite(reset);
  return {
    id: id.slice(0, 200),
    label,
    usedPercent: Number.isFinite(used) ? Math.min(100, Math.max(0, used)) : null,
    startsAt: valid ? new Date(reset - length).toISOString() : null,
    resetsAt: valid ? new Date(reset).toISOString() : null
  };
}
function toLimits(rateLimits) {
  const out = WINDOWS.flatMap(([id, label, length]) => rateLimits[id] ? [toLimit(id, label, length, rateLimits[id])] : []);
  for (const model of Array.isArray(rateLimits.model_scoped) ? rateLimits.model_scoped : []) {
    const label = text(model?.display_name);
    if (!label || out.some((l) => l.label.toLowerCase() === label.toLowerCase())) continue;
    out.push(toLimit(`model:${label.toLowerCase().replace(/\s+/g, "-")}`, label, WEEK, model));
  }
  return out.slice(0, 32);
}
async function accountId(q) {
  try {
    const [init, info] = await Promise.all([q.initializationResult(), q.accountInfo()]);
    const org = init?.stored_login_organization_uuid;
    if (!org || !info?.email) return void 0;
    return createHash("sha256").update(`anthropic:${org}${info.email}`).digest("hex").slice(0, 16);
  } catch {
    return void 0;
  }
}
async function readLimits(ctx, seams = {}) {
  const reading = (status, plan, limits, account) => [
    { provider: "anthropic", providerLabel: "Anthropic", ...account ? { account } : {}, plan, status, readAt: (/* @__PURE__ */ new Date()).toISOString(), limits }
  ];
  const { CLAUDE_CODE_OAUTH_TOKEN: _login, ...env } = claudeChildEnv(ctx.env);
  let q;
  let done = false;
  let endInput = () => {
  };
  const inputEnded = new Promise((resolve) => endInput = resolve);
  async function* noPrompt() {
    await inputEnded;
  }
  const read = async () => {
    const query = seams.query ?? await loadQuery();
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
        maxTurns: 1
      }
    });
    void (async () => {
      for await (const _ of q) ;
    })().catch(() => {
    });
    const [usage, account] = await Promise.all([q.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true }), accountId(q)]);
    if (!usage?.rate_limits_available || !usage.rate_limits) return reading("unavailable", null, []);
    return reading("ok", text(usage.subscription_type), toLimits(usage.rate_limits), account);
  };
  let timer;
  try {
    return await Promise.race([
      read(),
      new Promise((resolve) => timer = setTimeout(() => resolve(reading("unavailable", null, [])), seams.timeoutMs ?? TIMEOUT_MS))
    ]);
  } catch {
    return reading("unavailable", null, []);
  } finally {
    done = true;
    clearTimeout(timer);
    endInput();
    try {
      q?.close?.();
    } catch {
    }
  }
}

// src/provider.ts
import { createStatelessProvider } from "pi-claude-bridge-stateless/stateless";
import { mkdirSync } from "node:fs";
import { basename, dirname as dirname2, join as join2 } from "node:path";
import { getModels } from "@earendil-works/pi-ai/compat";
var PROVIDER_ID = "claude-subscription";
var NO_TOOL_SEARCH = { ENABLE_TOOL_SEARCH: "false" };
var FAMILY_ORDER = ["fable", "opus", "sonnet", "haiku"];
var rank = (id) => {
  const [, family, major, minor] = id.split("-");
  return { family, t: [Number(major) || 0, Number(minor) || 0] };
};
var ONE_M = /* @__PURE__ */ new Set([
  "claude-fable-5",
  "claude-fable-5-1",
  "claude-opus-5-6",
  "claude-sonnet-5-6",
  "claude-opus-5-5",
  "claude-opus-5",
  "claude-opus-4-8",
  "claude-opus-4-7",
  "claude-sonnet-5",
  "claude-sonnet-5-5",
  "claude-haiku-5-5"
]);
var buildSubscriptionModels = (catalog) => catalog.filter((m) => typeof m.id === "string" && !/-20\d{6}$/.test(m.id)).sort((a, b) => {
  const fa = FAMILY_ORDER.indexOf(rank(a.id).family), fb = FAMILY_ORDER.indexOf(rank(b.id).family);
  const ta = fa === -1 ? FAMILY_ORDER.length : fa, tb = fb === -1 ? FAMILY_ORDER.length : fb;
  if (ta !== tb) return ta - tb;
  const ra = rank(a.id).t, rb = rank(b.id).t;
  return ra[0] !== rb[0] ? rb[0] - ra[0] : ra[1] !== rb[1] ? rb[1] - ra[1] : a.id.localeCompare(b.id);
}).map(({ id, name, reasoning, input, maxTokens, thinkingLevelMap }) => {
  const oneM = ONE_M.has(id);
  return {
    id,
    name: oneM && !/\b1M\b/i.test(name) ? `${name} 1M` : name,
    reasoning,
    input,
    contextWindow: oneM ? 1e6 : 2e5,
    maxTokens,
    thinkingLevelMap,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
  };
});
var withFreshSystemPrompt = (queryFn) => (args) => {
  const sp = args?.options?.systemPrompt;
  let next;
  if (typeof sp === "string" || Array.isArray(sp)) next = { type: "custom", prompt: sp, snapshot: false };
  else if (sp && typeof sp === "object" && sp.snapshot === void 0) next = { ...sp, snapshot: false };
  else return queryFn(args);
  return queryFn({ ...args, options: { ...args.options, systemPrompt: next } });
};
var lazySdkQuery = (load = loadQuery) => (args) => {
  let real;
  let closed = false;
  const started = load().then((q) => {
    real = q(args);
    if (closed) real.close?.();
    return real;
  });
  started.catch(() => {
  });
  return {
    async *[Symbol.asyncIterator]() {
      const q = await started;
      yield* q;
    },
    close: () => {
      closed = true;
      try {
        real?.close?.();
      } catch {
      }
    }
  };
};
var claudeStatelessModels = (_ctx, id = PROVIDER_ID) => buildSubscriptionModels(getModels("anthropic")).map((m) => ({ ...m, api: id, provider: id, baseUrl: id }));
var claudeStatelessPaths = (ctx, id = PROVIDER_ID) => {
  const den = ctx.env.WOLF_DEN;
  if (!den) throw new Error(`${id}: WOLF_DEN is not set (wolfd sets it); refusing to put session files in the working directory`);
  const root = join2(dirname2(den), id, basename(den));
  return { sessionDir: join2(root, "sessions"), debugLogPath: join2(root, "debug.log") };
};
var withExecOptions = (queryFn, execOpts) => (args) => Object.keys(execOpts).length ? queryFn({ ...args, options: { ...args?.options, ...execOpts } }) : queryFn(args);
var makeStatelessFactory = (id, exec = {}) => (ctx) => {
  const execOpts = {
    ...exec.pathToClaudeCodeExecutable ? { pathToClaudeCodeExecutable: exec.pathToClaudeCodeExecutable } : {},
    ...exec.executable ? { executable: exec.executable } : {}
  };
  const seams = ctx.seams?.[id] ?? {};
  const { sessionDir, debugLogPath } = claudeStatelessPaths(ctx, id);
  try {
    mkdirSync(sessionDir, { recursive: true });
  } catch (e) {
    console.warn(`${id}: cannot create ${sessionDir}: ${e instanceof Error ? e.message : String(e)}`);
  }
  const handle = (seams.createProvider ?? createStatelessProvider)({
    id,
    models: seams.models ?? claudeStatelessModels(ctx, id),
    sessionDir,
    env: { ...ctx.env, ...NO_TOOL_SEARCH },
    debug: true,
    continuePrompt: ctx.kit.continuePrompt,
    debugLogPath,
    // Always wrapped, whoever builds the registry (wolfd passes no seams; the pi entry injects the host query).
    queryFn: ctx.kit.rewriteTurnLimit(withFreshSystemPrompt(withExecOptions(seams.queryFn ?? lazySdkQuery(), execOpts)))
  });
  ctx.kit.guardStreams(handle.provider);
  const p = handle.provider;
  p.stream = ctx.kit.withRoundRetry(p.stream.bind(p), void 0, (sid) => handle.forget(sid));
  p.streamSimple = ctx.kit.withRoundRetry(p.streamSimple.bind(p), void 0, (sid) => handle.forget(sid));
  return { provider: handle.provider, forget: (sid) => void handle.forget(sid), dispose: () => void handle.dispose() };
};

// src/index.ts
var factory = makeStatelessFactory(PROVIDER_ID);
var index_default = {
  apiVersion: 1,
  createProvider: (ctx) => factory(ctx),
  createEngineAdapter: ({ kit, env }) => new ClaudeAgentSdkAdapter({ kit, env }),
  models: (ctx) => claudeStatelessModels(ctx, PROVIDER_ID),
  /** One picker entry; no price (a login token, not metered per token). */
  catalog: (ctx) => [
    {
      provider: PROVIDER_ID,
      label: "Claude (subscription)",
      models: claudeStatelessModels(ctx, PROVIDER_ID).map((m) => ({
        id: m.id,
        label: m.name,
        hint: m.reasoning ? "Extended thinking" : "No extended thinking",
        contextWindow: m.contextWindow
      }))
    }
  ],
  limitsProvider: { provider: "anthropic", providerLabel: "Anthropic" },
  /** Plan limits of this machine's Claude Code login; see limits.ts. */
  limits: (ctx) => readLimits(ctx),
  warm: async (_ctx) => warmClaudeAgentSdk()
};
export {
  PROVIDER_ID,
  index_default as default
};
