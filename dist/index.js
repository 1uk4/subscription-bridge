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
    const sdkQuery2 = query({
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
      for await (const message of sdkQuery2) {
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

// src/stateless/index.ts
import { createProvider } from "@earendil-works/pi-ai/models";

// src/stateless/auth.ts
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir, platform } from "node:os";
import { join as join2 } from "node:path";
var OAUTH_SOURCE = "claude-code-oauth";
var KEYCHAIN_SERVICE = "Claude Code-credentials";
var CACHE_MS = 3e4;
function keychainHasLogin() {
  return new Promise((resolve) => {
    execFile("security", ["find-generic-password", "-s", KEYCHAIN_SERVICE], { timeout: 5e3 }, (err) => resolve(!err));
  });
}
async function detectClaudeLogin(probes = {}) {
  const env = probes.env ?? process.env;
  if (env.CLAUDE_CODE_OAUTH_TOKEN) return "CLAUDE_CODE_OAUTH_TOKEN";
  const exists = probes.fileExists ?? existsSync;
  const configDir = env.CLAUDE_CONFIG_DIR || join2(homedir(), ".claude");
  if (exists(join2(configDir, ".credentials.json"))) return "~/.claude/.credentials.json";
  if ((probes.platform ?? platform()) === "darwin" && await (probes.keychain ?? keychainHasLogin)()) return "macOS Keychain";
  return void 0;
}
function cachedLoginDetector(probes, now = Date.now) {
  let at = 0;
  let value;
  return async () => {
    if (at && now() - at < CACHE_MS) return value;
    value = await detectClaudeLogin(probes);
    at = now();
    return value;
  };
}

// src/stateless/provider.ts
import { createHash as createHash3, randomUUID } from "node:crypto";
import { existsSync as existsSync3, utimesSync } from "node:fs";
import { dirname as dirname4 } from "node:path";
import { query as sdkQuery } from "@anthropic-ai/claude-agent-sdk";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { createSession, deleteSession, getSessionPath, repairToolPairing } from "cc-session-io";

// src/stateless/shared/convert.ts
import { pascalCase } from "change-case";

// src/stateless/shared/skills.ts
var MCP_SERVER_NAME = "custom-tools";
var MCP_TOOL_PREFIX = `mcp__${MCP_SERVER_NAME}__`;

// src/stateless/shared/convert.ts
var PROVIDER_ID = "claude-bridge";
var PI_TO_SDK_TOOL_NAME = {
  read: "Read",
  write: "Write",
  edit: "Edit",
  bash: "Bash"
};
function sanitizeToolId(id, cache) {
  const existing = cache.get(id);
  if (existing) return existing;
  const clean = id.replace(/[^a-zA-Z0-9_-]/g, "_");
  cache.set(id, clean);
  return clean;
}
function mapPiToolNameToSdk(name, customToolNameToSdk) {
  if (!name) return "";
  const normalized = name.toLowerCase();
  if (normalized.startsWith(MCP_TOOL_PREFIX)) return name;
  if (!customToolNameToSdk) return PI_TO_SDK_TOOL_NAME[normalized] ?? pascalCase(name);
  return customToolNameToSdk.get(name) ?? customToolNameToSdk.get(normalized) ?? `${MCP_TOOL_PREFIX}${name}`;
}
function messageContentToText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts = [];
  let hasText = false;
  for (const block of content) {
    if (block.type === "text" && block.text) {
      parts.push(block.text);
      hasText = true;
    } else if (block.type !== "text" && block.type !== "image") {
      parts.push(`[${block.type}]`);
    }
  }
  return hasText ? parts.join("\n") : "";
}
function nonEmptyToolResultContent(msg, customToolNameToSdk) {
  const content = toolResultContent(msg.content);
  if (typeof content !== "string" || content.trim()) return content;
  return noOutputPlaceholder(!!msg.isError, mapPiToolNameToSdk(msg.toolName, customToolNameToSdk));
}
function toolResultContent(content) {
  if (typeof content === "string" || !Array.isArray(content)) return messageContentToText(content) || "";
  const images = content.filter((b) => b.type === "image" && b.data && b.mimeType);
  if (!images.length) return messageContentToText(content) || "";
  const blocks = [];
  for (const block of content) {
    if (block.type === "text" && block.text) blocks.push({ type: "text", text: block.text });
    else if (block.type === "image" && block.data && block.mimeType) {
      blocks.push({ type: "image", source: { type: "base64", media_type: block.mimeType, data: block.data } });
    } else if (block.type !== "text" && block.type !== "image") {
      blocks.push({ type: "text", text: `[${block.type}]` });
    }
  }
  return blocks;
}
function noOutputPlaceholder(isError, sdkToolName) {
  return isError ? "Command failed with no output" : `(${sdkToolName} completed with no output)`;
}
function convertPiMessages(messages, customToolNameToSdk) {
  const anthropicMessages = [];
  const sanitizedIds = /* @__PURE__ */ new Map();
  const dropped = { thinking: 0, abortedTurns: 0, providers: /* @__PURE__ */ new Set(), other: /* @__PURE__ */ new Map() };
  let turnResults = null;
  let turnAssistantIdx = null;
  for (const msg of messages) {
    if (msg.role === "user") {
      if (typeof msg.content === "string") {
        anthropicMessages.push({ role: "user", content: msg.content || "[empty]" });
      } else if (Array.isArray(msg.content)) {
        const parts = [];
        for (const block of msg.content) {
          if (block.type === "text" && block.text) parts.push({ type: "text", text: block.text });
          else if (block.type === "image" && block.data && block.mimeType) {
            parts.push({ type: "image", source: { type: "base64", media_type: block.mimeType, data: block.data } });
          }
        }
        anthropicMessages.push({ role: "user", content: parts.length ? parts : "[image]" });
      } else {
        anthropicMessages.push({ role: "user", content: "[empty]" });
      }
    } else if (msg.role === "assistant") {
      const content = Array.isArray(msg.content) ? msg.content : [];
      const blocks = [];
      for (const block of content) {
        if (block.type === "text" && block.text) {
          blocks.push({ type: "text", text: block.text });
        } else if (block.type === "thinking") {
          const sig = block.thinkingSignature;
          if (msg.provider === PROVIDER_ID && sig) {
            blocks.push({ type: "thinking", thinking: block.thinking ?? "", signature: sig });
          } else {
            dropped.thinking++;
            dropped.providers.add(msg.provider ?? "unknown");
          }
        } else if (block.type === "toolCall") {
          const toolName = mapPiToolNameToSdk(block.name, customToolNameToSdk);
          blocks.push({ type: "tool_use", id: sanitizeToolId(block.id, sanitizedIds), name: toolName, input: block.arguments ?? {} });
        } else {
          dropped.other.set(block.type, (dropped.other.get(block.type) ?? 0) + 1);
        }
      }
      if (!content.length) {
        dropped.abortedTurns++;
        continue;
      }
      if (!blocks.length) blocks.push({ type: "text", text: "[incompatible content omitted]" });
      turnResults = null;
      turnAssistantIdx = anthropicMessages.length;
      anthropicMessages.push({ role: "assistant", content: blocks });
    } else if (msg.role === "toolResult") {
      const block = { type: "tool_result", tool_use_id: sanitizeToolId(msg.toolCallId, sanitizedIds), content: nonEmptyToolResultContent(msg, customToolNameToSdk), is_error: msg.isError };
      if (turnResults) {
        turnResults.content.push(block);
      } else {
        turnResults = { role: "user", content: [block] };
        anthropicMessages.splice(turnAssistantIdx === null ? anthropicMessages.length : turnAssistantIdx + 1, 0, turnResults);
      }
    }
  }
  return { anthropicMessages, sanitizedIds, dropped };
}

// src/stateless/shared/mcp-server.ts
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
var TOOL_USE_ID_META = "claudecode/toolUseId";
function assertObjectSchema(tool) {
  const schema = tool.inputSchema;
  if (!schema || schema.type !== "object") {
    throw new Error(`${tool.name}: MCP tool parameters must be an object schema, got ${JSON.stringify(schema)}`);
  }
}
var ROOT_COMBINATORS = ["anyOf", "oneOf", "allOf"];
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function resolveLocalRef(branch, root) {
  if (!isRecord(branch) || typeof branch.$ref !== "string") return branch;
  const match = /^#\/(\$defs|definitions)\/([^/]+)$/.exec(branch.$ref);
  const defs = match && root[match[1]];
  const target = match && isRecord(defs) ? defs[match[2]] : void 0;
  return isRecord(target) ? target : branch;
}
function branchGroup(branch) {
  if (!isRecord(branch)) return null;
  const { required, properties } = branch;
  if (Array.isArray(required) && required.length > 0 && required.every((key) => typeof key === "string")) return required.join(", ");
  const keys = isRecord(properties) ? Object.keys(properties) : [];
  return keys.length > 0 ? keys.join(", ") : null;
}
function combinatorNote(combinators, branchesOf) {
  if (!combinators.includes("anyOf") && !combinators.includes("oneOf")) {
    return "Input constraint: all listed parameters apply together (flattened from a JSON Schema allOf).";
  }
  const key = combinators.includes("oneOf") ? "oneOf" : "anyOf";
  const rule = key === "oneOf" ? "Provide parameters for exactly one of" : "Provide parameters for at least one of";
  const groups = [...new Set(branchesOf(key).map(branchGroup).filter((group) => group !== null))];
  if (groups.length === 0) return `Input constraint: ${rule} the documented parameter groups (flattened from a JSON Schema ${key}).`;
  return `Input constraint: ${rule}: ${groups.map((group) => `(${group})`).join(" or ")}.`;
}
function flattenRootCombinators(schema) {
  const combinators = ROOT_COMBINATORS.filter((key) => key in schema);
  if (combinators.length === 0) return { schema };
  const { anyOf: _anyOf, oneOf: _oneOf, allOf: _allOf, ...rest } = schema;
  const branchesOf = (key) => {
    const branches = schema[key];
    return Array.isArray(branches) ? branches.map((branch) => resolveLocalRef(branch, schema)) : [];
  };
  const properties = {};
  const required = [];
  const addProperties = (source) => {
    if (!isRecord(source) || !isRecord(source.properties)) return;
    for (const [key, value] of Object.entries(source.properties)) if (!(key in properties)) properties[key] = value;
  };
  const addRequired = (source) => {
    if (!isRecord(source) || !Array.isArray(source.required)) return;
    for (const key of source.required) if (typeof key === "string" && !required.includes(key)) required.push(key);
  };
  addProperties(schema);
  for (const key of combinators) for (const branch of branchesOf(key)) addProperties(branch);
  addRequired(schema);
  for (const branch of branchesOf("allOf")) addRequired(branch);
  const flat = { ...rest, type: "object", properties };
  if (required.length > 0) flat.required = required;
  else delete flat.required;
  return { schema: flat, note: combinatorNote(combinators, branchesOf) };
}
function createToolServer(name, tools) {
  const server = new McpServer({ name, version: "1.0.0" }, { capabilities: { tools: {} } });
  const byName = new Map(tools.map((tool) => [tool.name, tool]));
  for (const tool of tools) assertObjectSchema(tool);
  server.server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: tools.map((tool) => {
      const { schema, note } = flattenRootCombinators(tool.inputSchema);
      return {
        name: tool.name,
        description: [note, tool.description].filter(Boolean).join("\n\n"),
        inputSchema: schema
      };
    })
  }));
  server.server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const tool = byName.get(request.params.name);
    if (!tool) throw new Error(`Unknown tool: ${request.params.name}`);
    const toolCallId = request.params._meta?.[TOOL_USE_ID_META];
    if (typeof toolCallId !== "string") {
      throw new Error(`${tool.name}: tools/call is missing _meta["${TOOL_USE_ID_META}"] \u2014 cannot pair the result with its tool call`);
    }
    const { content, isError } = await tool.handler(toolCallId);
    return { content, isError };
  });
  return { type: "sdk", name, instance: server };
}

// src/stateless/shared/usage.ts
import { calculateCost } from "@earendil-works/pi-ai";
function updateUsage(output, usage, model) {
  if (usage.input_tokens != null) output.usage.input = usage.input_tokens;
  if (usage.output_tokens != null) output.usage.output = usage.output_tokens;
  if (usage.cache_read_input_tokens != null) output.usage.cacheRead = usage.cache_read_input_tokens;
  if (usage.cache_creation_input_tokens != null) output.usage.cacheWrite = usage.cache_creation_input_tokens;
  const reasoning = usage.output_tokens_details?.thinking_tokens;
  if (reasoning != null) output.usage.reasoning = reasoning;
  output.usage.totalTokens = output.usage.input + output.usage.output + output.usage.cacheRead + output.usage.cacheWrite;
  calculateCost(model, output.usage);
  const promptTokens = output.usage.input + output.usage.cacheRead + output.usage.cacheWrite;
  const report = { cachePct: promptTokens > 0 ? Math.round(output.usage.cacheRead / promptTokens * 100) : 0 };
  if (reasoning != null) report.reasoning = reasoning;
  return report;
}

// src/stateless/debuglog.ts
import { appendFileSync, mkdirSync, renameSync, statSync } from "node:fs";
import { dirname as dirname2, join as join3 } from "node:path";
import { homedir as homedir2 } from "node:os";
var MAX_LOG_BYTES = 10 * 1024 * 1024;
var MAX_FIELD_CHARS = 2048;
function debugLogFile(cfg) {
  return cfg.debugLogPath || process.env.CLAUDE_BRIDGE_DEBUG_PATH || join3(homedir2(), ".pi", "agent", "claude-bridge-stateless.log");
}
function redact(s) {
  let out = s.replace(/Bearer\s+[A-Za-z0-9._~+\/=-]+/gi, "Bearer [redacted]").replace(/sk-[A-Za-z0-9_-]{6,}/g, "sk-[redacted]").replace(/("?(?:access|refresh|id)_?token"?\s*[:=]\s*"?)[^"\s,}]+/gi, "$1[redacted]").replace(/(oauth[\w-]*(?:token)?\s*[:=]\s*)\S+/gi, "$1[redacted]");
  if (out.length > MAX_FIELD_CHARS) out = out.slice(0, MAX_FIELD_CHARS) + `\u2026[+${out.length - MAX_FIELD_CHARS} chars]`;
  return out;
}
var madeDirs = /* @__PURE__ */ new Set();
function makeDebug(cfg) {
  return (e) => {
    const raw = typeof e === "string" ? { event: "note", msg: e } : e;
    const ev = { event: raw.event };
    for (const [k, v] of Object.entries(raw)) ev[k] = typeof v === "string" ? redact(v) : v;
    if (typeof cfg.debug === "function") {
      try {
        cfg.debug(ev);
      } catch {
      }
    }
    try {
      const env = process.env.CLAUDE_BRIDGE_DEBUG === "1" || process.env.CLAUDE_BRIDGE_DEBUG === "true";
      if (cfg.debug !== true && !env) return;
      const file = debugLogFile(cfg);
      const dir = dirname2(file);
      if (!madeDirs.has(dir)) {
        mkdirSync(dir, { recursive: true });
        madeDirs.add(dir);
      }
      try {
        if (statSync(file).size > MAX_LOG_BYTES) renameSync(file, file + ".1");
      } catch {
      }
      appendFileSync(file, JSON.stringify({ ts: (/* @__PURE__ */ new Date()).toISOString(), ...ev }) + "\n", { mode: 384 });
    } catch {
    }
  };
}

// src/stateless/effort.ts
var REASONING_TO_EFFORT = { minimal: "low", low: "low", medium: "medium", high: "high", xhigh: "max", max: "max" };
var VALID = /* @__PURE__ */ new Set(["low", "medium", "high", "xhigh", "max"]);
function thinkingFor(model, reasoning) {
  if (reasoning || !model.reasoning || model.thinkingLevelMap?.off === null) return void 0;
  return { type: "disabled" };
}
function effortFor2(model, reasoning) {
  if (!reasoning) return void 0;
  const mapped = model.thinkingLevelMap?.[reasoning];
  if (mapped === void 0) return REASONING_TO_EFFORT[reasoning];
  return VALID.has(mapped) ? mapped : void 0;
}

// src/stateless/env.ts
var CC_CHILD_ENV2 = {
  ENABLE_CLAUDEAI_MCP_SERVERS: "0",
  DISABLE_AUTO_COMPACT: "1",
  CLAUDE_CODE_ELEGANT_MEADOW: "0"
};
var STRIPPED_ENV = [
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_BASE_URL",
  "ANTHROPIC_CUSTOM_HEADERS",
  "CLAUDE_CODE_USE_BEDROCK",
  "CLAUDE_CODE_USE_VERTEX"
];
function childEnv(base = process.env) {
  const rest = { ...base };
  for (const k of STRIPPED_ENV) delete rest[k];
  return {
    ...rest,
    ...CC_CHILD_ENV2,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    // A resumed session ending at a tool result looks like an interrupted turn to CC, which then inserts "Continue from where you left off."; every stateless tool round is that case (upstream 2edde93).
    CLAUDE_CODE_RESUME_INTERRUPTED_TURN_MAX_AGE_MS: "1",
    // Without this CC adds "The user hasn't heard from you in a while..." after 5 assistant messages with no visible text (upstream f502f5d).
    CLAUDE_CODE_SILENT_TURN_REMINDER: "0",
    // CC cuts MCP tool descriptions at 4096 characters by default (upstream f502f5d).
    CLAUDE_CODE_MAX_MCP_DESCRIPTION_LENGTH: "16384"
  };
}

// src/stateless/errors.ts
import { isRetryableAssistantError } from "@earendil-works/pi-ai";
var FATAL_CODES = /* @__PURE__ */ new Set(["authentication_failed", "oauth_org_not_allowed", "account_on_hold", "verification_required", "billing_error", "invalid_request", "model_not_found", "cloud_credential_error", "max_output_tokens"]);
var RETRYABLE_CODES = /* @__PURE__ */ new Set(["rate_limit", "overloaded", "server_error"]);
var QUOTA_TEXT = /usage limit|limit reached|quota|resets? (at|in)\b|\d+-hour limit|weekly limit|out of (credits|budget)/i;
var FATAL_TEXT = /authenticat|unauthori[sz]ed|invalid.{0,12}(api.?key|token|credential)|not logged in|please run \/login|oauth|permission|forbidden|invalid.?request|bad request|model.{0,20}not.?found/i;
var RETRYABLE_TEXT = /rate.?limit|too many requests|overloaded|capacity|temporar|unavailable|timed? ?out|timeout|connection|network|socket|ECONN|ETIMEDOUT|server.?error|internal.?error/i;
function isQuotaExhaustion(text2) {
  if (!QUOTA_TEXT.test(text2)) return false;
  return !(/rate.?limit/i.test(text2) && !/usage|quota|resets?|hour|weekly|credits|budget/i.test(text2));
}
function classifyError(text2, opts = {}) {
  const { code, status } = opts;
  if (code && FATAL_CODES.has(code)) return "fatal";
  if (isQuotaExhaustion(text2)) return "fatal";
  if (code && RETRYABLE_CODES.has(code)) return "retryable";
  if (status != null && status >= 500) return "retryable";
  if (status === 400 || status === 401 || status === 403 || status === 404) return "fatal";
  if (FATAL_TEXT.test(text2)) return "fatal";
  if (RETRYABLE_TEXT.test(text2)) return "retryable";
  if (status === 429) return "fatal";
  return "unknown";
}
var BridgeError = class extends Error {
  constructor(message, errorClass, code, raw = message) {
    super(message);
    this.errorClass = errorClass;
    this.code = code;
    this.raw = raw;
    this.name = "BridgeError";
  }
};
var asMessage = (errorMessage) => ({ stopReason: "error", errorMessage });
var piRetries = (text2) => isRetryableAssistantError(asMessage(text2));
var PERMANENT = /GoUsageLimitError|FreeUsageLimitError|Monthly usage limit reached|available balance|insufficient_quota|out of budget|quota exceeded|billing|subscription_sharing_usage_limit_exceeded/gi;
var TRANSIENT = /overloaded|server_busy|servers are currently busy|high demand|at capacity|rate.?limit|too many requests|service.?unavailable|server.?error|internal.?error|provider.?returned.?(an.?)?error|network.?error|connection.?(error|refused|lost)|other side closed|fetch failed|getaddrinfo|ENOTFOUND|EAI_AGAIN|upstream.?connect|reset before headers|timed? ?out|timeout|temporar/gi;
function fatalText(raw, code) {
  const reset = raw.match(/resets?\s+(?:at|in)?\s*[^.\n]{1,60}/i)?.[0].trim();
  let detail = isQuotaExhaustion(raw) ? `usage limit reached${reset ? `; ${reset}` : ""}` : code === "max_output_tokens" ? "the output token limit was hit" : raw.trim() || "Claude Code returned an error";
  const head = "Claude request failed (fatal, do not retry): ";
  let msg = head + detail;
  if (!piRetries(msg)) return msg;
  detail = detail.replace(/\d{3,}/g, "#");
  msg = head + detail;
  if (!piRetries(msg)) return msg;
  detail = detail.replace(TRANSIENT, "\u2026");
  msg = head + detail;
  if (!piRetries(msg)) return msg;
  return head + "see the debug log for details";
}
function retryableText(raw, code) {
  const label = code === "overloaded" || /overloaded|capacity/i.test(raw) ? "Claude overloaded" : code === "server_error" || /server.?error|internal.?error/i.test(raw) ? "Claude server error" : "Claude rate limit";
  const head = `${label} (retryable): `;
  let msg = head + (raw.trim() || "temporary failure").replace(PERMANENT, "\u2026");
  if (piRetries(msg)) return msg;
  msg = `${label} (retryable)`;
  return piRetries(msg) ? msg : "Claude rate limit (retryable): rate limit";
}
function roundError(text2, opts = {}) {
  const cls = classifyError(text2, opts);
  if (cls === "retryable") return new BridgeError(retryableText(text2, opts.code), cls, opts.code, text2);
  if (cls === "fatal") return new BridgeError(fatalText(text2, opts.code), cls, opts.code, text2);
  return new BridgeError(text2.trim() || "Claude Code returned an error", cls, opts.code, text2);
}
var fmt = (ms) => ms >= 6e4 && ms % 6e4 === 0 ? `${ms / 6e4} min` : ms >= 1e3 ? `${Math.round(ms / 100) / 10} s` : `${ms} ms`;
function timeoutError(kind, ms) {
  return new BridgeError(
    kind === "idle" ? `Claude connection lost: no message from Claude Code for ${fmt(ms)} (idle timeout), query killed` : `Claude connection lost: round did not finish within ${fmt(ms)} (round timeout), query killed`,
    "retryable",
    kind === "idle" ? "idle_timeout" : "round_timeout"
  );
}

// src/stateless/guard.ts
function makeGuard(idleMs, roundMs, onFire) {
  let idle, total;
  let fired;
  let disposed = false;
  let reject;
  const rejection = new Promise((_, rj) => {
    reject = rj;
  });
  rejection.catch(() => {
  });
  const dispose = () => {
    disposed = true;
    if (idle) clearTimeout(idle);
    if (total) clearTimeout(total);
    idle = total = void 0;
  };
  const fire = (kind, ms) => {
    if (fired || disposed) return;
    fired = timeoutError(kind, ms);
    dispose();
    reject(fired);
    onFire(kind, ms);
  };
  const arm = () => {
    if (idle) clearTimeout(idle);
    idle = setTimeout(() => fire("idle", idleMs), idleMs);
  };
  total = setTimeout(() => fire("round", roundMs), roundMs);
  arm();
  return { rejection, get fired() {
    return fired;
  }, touch() {
    if (!fired && !disposed) arm();
  }, dispose };
}

// src/stateless/patch.ts
import { readFileSync, renameSync as renameSync2, rmSync, writeFileSync } from "node:fs";
function patchToolResults(path2, results, opts = {}) {
  const raw = readFileSync(path2, "utf8");
  const trailingNewline = raw.endsWith("\n");
  const lines = raw.split("\n").filter(Boolean);
  const patched = /* @__PURE__ */ new Set();
  const out = lines.map((line) => {
    let rec;
    try {
      rec = JSON.parse(line);
    } catch {
      return line;
    }
    if (rec?.type !== "user" || !Array.isArray(rec.message?.content)) return line;
    let changed = false;
    for (const block of rec.message.content) {
      if (block?.type !== "tool_result" || !results.has(block.tool_use_id)) continue;
      const r = results.get(block.tool_use_id);
      block.content = r.content;
      if (r.isError) block.is_error = true;
      else delete block.is_error;
      if (typeof rec.toolUseResult === "string") rec.toolUseResult = typeof r.content === "string" ? r.content : JSON.stringify(r.content);
      patched.add(block.tool_use_id);
      changed = true;
    }
    return changed ? JSON.stringify(rec) : line;
  });
  if (opts.requireAll && patched.size < results.size) return [...patched];
  if (patched.size) {
    const tmp = `${path2}.tmp`;
    rmSync(tmp, { force: true });
    writeFileSync(tmp, out.join("\n") + (trailingNewline ? "\n" : ""));
    opts.beforeRename?.();
    renameSync2(tmp, path2);
  }
  return [...patched];
}

// src/stateless/plan.ts
var CONTINUE_PROMPT = "[Continue from the tool result above.]";
function blocksOf(users) {
  const out = [];
  for (const m of users) {
    const parts = typeof m.content === "string" ? [{ type: "text", text: m.content }] : Array.isArray(m.content) ? m.content : [];
    const mine = [];
    for (const b of parts) {
      if (b?.type === "image") mine.push({ type: "image", source: { type: "base64", media_type: b.mimeType, data: b.data } });
      else if (b?.type === "text" && b.text) mine.push({ type: "text", text: b.text });
    }
    if (!mine.length) continue;
    if (out.length) out.push({ type: "text", text: "\n\n" });
    out.push(...mine);
  }
  return out;
}
function textOf(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((b) => b?.type === "text" ? b.text : b?.type === "image" ? "[image]" : "").filter(Boolean).join("\n");
}
function replaySystem(messages) {
  const contents = [];
  const sections = /* @__PURE__ */ new Map();
  const tools = /* @__PURE__ */ new Map();
  let declared = false;
  for (const m of messages) {
    if (m.role !== "system") continue;
    const c = textOf(m.content);
    if (c) contents.push(c);
    for (const [name, v] of Object.entries(m.sections ?? {})) {
      if (v === null) sections.delete(name);
      else if (typeof v === "string") sections.set(name, v);
    }
    if (m.toolsAdded || m.toolsRemoved) declared = true;
    for (const r of m.toolsRemoved ?? []) tools.delete(r.name);
    for (const t of m.toolsAdded ?? []) tools.set(t.name, t);
  }
  const prompt = [...contents, ...[...sections.values()].filter(Boolean)].join("\n\n");
  return { prompt, tools: [...tools.values()], declared };
}
function resultContent(content) {
  if (typeof content === "string") return content;
  const parts = content ?? [];
  if (parts.every((b) => b?.type === "text")) return parts.map((b) => b.text).join("\n");
  return parts.map((b) => b?.type === "image" ? { type: "image", source: { type: "base64", media_type: b.mimeType, data: b.data } } : { type: "text", text: b?.text ?? "" });
}
function planRound(messages) {
  const { prompt: system, tools, declared: toolsDeclared } = replaySystem(messages);
  const rest = messages.filter((m) => m.role !== "system");
  let end = rest.length;
  const users = [];
  while (end > 0 && rest[end - 1].role === "user") users.unshift(rest[--end]);
  const afterUsers = end;
  const results = /* @__PURE__ */ new Map();
  while (end > 0 && rest[end - 1].role === "toolResult") {
    const m = rest[--end];
    let content = resultContent(m.content);
    if (typeof content === "string" && !content.trim()) content = noOutputPlaceholder(!!m.isError, `${MCP_TOOL_PREFIX}${m.toolName}`);
    results.set(m.toolCallId, { content, isError: !!m.isError });
  }
  const promptText = users.map((m) => textOf(m.content)).filter(Boolean).join("\n\n") || void 0;
  const hasImage = users.some((m) => Array.isArray(m.content) && m.content.some((b) => b?.type === "image"));
  const promptContent = hasImage ? blocksOf(users) : void 0;
  return { system, tools, toolsDeclared, history: rest.slice(0, end), importable: rest.slice(0, afterUsers), results, promptText, promptContent };
}

// src/stateless/store.ts
import { createHash as createHash2 } from "node:crypto";
import { existsSync as existsSync2, mkdirSync as mkdirSync2, readFileSync as readFileSync2, readdirSync, rmSync as rmSync2, statSync as statSync2, writeFileSync as writeFileSync2 } from "node:fs";
import { dirname as dirname3, join as join4 } from "node:path";
function pushLogical(out, role, content) {
  let cur = out[out.length - 1];
  if (!cur || cur.role !== role) {
    cur = { role, toolUseIds: [], toolResultIds: [] };
    out.push(cur);
  }
  if (!Array.isArray(content)) return;
  for (const b of content) {
    if (b?.type === "tool_use" && typeof b.id === "string") cur.toolUseIds.push(b.id);
    else if (b?.type === "tool_result" && typeof b.tool_use_id === "string") cur.toolResultIds.push(b.tool_use_id);
  }
}
function logicalFromMessages(messages, mapId = (x) => x) {
  const out = [];
  for (const m of messages) pushLogical(out, m.role, m.content);
  for (const l of out) {
    l.toolUseIds = l.toolUseIds.map(mapId);
    l.toolResultIds = l.toolResultIds.map(mapId);
  }
  return out;
}
function logicalFromFile(path2) {
  const out = [];
  let asstId;
  for (const line of readFileSync2(path2, "utf8").split("\n")) {
    if (!line) continue;
    let rec;
    try {
      rec = JSON.parse(line);
    } catch {
      throw new Error("unparseable record");
    }
    if (rec?.type !== "user" && rec?.type !== "assistant" || rec.isSidechain || !rec.message?.role) continue;
    if (rec.isMeta || rec.isApiErrorMessage || rec.message.model === "<synthetic>") continue;
    if (rec.type === "assistant" && !(Array.isArray(rec.message.content) && rec.message.content.some((b) => b?.type === "text" && b.text || b?.type === "tool_use"))) continue;
    if (rec.type === "assistant") {
      const id = typeof rec.message.id === "string" ? rec.message.id : void 0;
      const gap = out[out.length - 1], turn = out[out.length - 2];
      if (id && id === asstId && gap?.role === "user" && gap.toolResultIds.length && turn?.role === "assistant") {
        out.pop();
        pushLogical(out, "assistant", rec.message.content);
        out.push(gap);
        continue;
      }
      asstId = id;
    }
    pushLogical(out, rec.message.role, rec.message.content);
  }
  return out;
}
function firstUserDigest(messages) {
  const texts = [];
  for (const m of messages) {
    if (m.role === "system") continue;
    if (m.role !== "user") break;
    if (typeof m.content === "string") texts.push(m.content);
    else if (Array.isArray(m.content)) {
      for (const b of m.content) if (b?.type === "text") texts.push(b.text);
    }
  }
  return createHash2("sha256").update(texts.join(" ").replace(/\s+/g, " ").trim()).digest("hex");
}
var firstFor = (path2) => `${path2}.first`;
function saveFirstUser(path2, digest) {
  mkdirSync2(dirname3(path2), { recursive: true });
  writeFileSync2(firstFor(path2), digest);
}
function sameFirstUser(path2, digest) {
  try {
    return readFileSync2(firstFor(path2), "utf8") === digest;
  } catch {
    return true;
  }
}
function holdsConversation(path2) {
  try {
    return logicalFromFile(path2).length > 2;
  } catch {
    return false;
  }
}
var sameSet = (a, b) => a.length === b.length && new Set(a).size === new Set(b).size && a.every((x) => b.includes(x));
function verifyAgainst(path2, expected, resultIds, firstUser) {
  let file;
  try {
    file = logicalFromFile(path2);
  } catch (e) {
    return `file unreadable: ${e?.message ?? e}`;
  }
  if (file.length !== expected.length) return `message count ${file.length} != transcript ${expected.length}`;
  if (!sameFirstUser(path2, firstUser)) return "first user message changed";
  for (let i = 0; i < file.length; i++) {
    if (file[i].role !== expected[i].role) return `role mismatch at message ${i}`;
    if (!sameSet(file[i].toolUseIds, expected[i].toolUseIds)) return `tool_use ids differ at message ${i}`;
    if (!sameSet(file[i].toolResultIds, expected[i].toolResultIds)) return `tool_result ids differ at message ${i}`;
  }
  const lastA = (l) => {
    for (let i = l.length - 1; i >= 0; i--) if (l[i].role === "assistant") return i;
    return -1;
  };
  const fi = lastA(file), ei = lastA(expected);
  if (fi !== ei) return "last assistant position differs";
  if (fi >= 0 && !sameSet(file[fi].toolUseIds, expected[ei].toolUseIds)) return `tool_use ids differ (file: ${file[fi].toolUseIds.join(",")}; transcript: ${expected[ei].toolUseIds.join(",")})`;
  if (resultIds.length) {
    if (fi < 0) return "results without an assistant message";
    if (!sameSet(resultIds, file[fi].toolUseIds)) return "transcript results do not match the file's last tool_use ids";
    const tail = file[fi + 1];
    if (!tail || tail.role !== "user" || !resultIds.every((id) => tail.toolResultIds.includes(id))) return "denial records missing after the last assistant message";
  }
  return void 0;
}
var tempFor = (path2) => `${path2}.tmp`;
function removeSessionFiles(path2) {
  if (!path2.endsWith(".jsonl")) return;
  rmSync2(path2, { force: true });
  rmSync2(tempFor(path2), { force: true });
  rmSync2(firstFor(path2), { force: true });
  rmSync2(path2.replace(/\.jsonl$/, ""), { recursive: true, force: true });
}
function createLocks() {
  const tails = /* @__PURE__ */ new Map();
  return (key) => {
    const prev = tails.get(key) ?? Promise.resolve();
    let done;
    const mine = new Promise((r) => {
      done = r;
    });
    const tail = prev.then(() => mine);
    tails.set(key, tail);
    let finished = false;
    const cancel = () => {
      if (finished) return;
      finished = true;
      done();
      void tail.then(() => {
        if (tails.get(key) === tail) tails.delete(key);
      });
    };
    return { acquired: prev, cancel };
  };
}
function sweepIdle(dir, ttlMs, now) {
  if (!(ttlMs > 0) || !existsSync2(dir)) return 0;
  let n = 0;
  for (const name of readdirSync(dir)) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jsonl(\.tmp|\.first)?$/i.test(name)) continue;
    const p = join4(dir, name);
    try {
      if (now - statSync2(p).mtimeMs <= ttlMs) continue;
      if (!name.endsWith(".jsonl")) rmSync2(p, { force: true });
      else {
        removeSessionFiles(p);
        n++;
      }
    } catch {
    }
  }
  return n;
}

// src/stateless/provider.ts
var DEFAULT_IDLE_TIMEOUT_MS = 9e4;
var DEFAULT_ROUND_TIMEOUT_MS = 6e5;
var DENY_REASON = "The caller runs tools itself; this call is recorded and executed outside this session.";
var UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function cliSessionId(piSessionId) {
  if (UUID.test(piSessionId)) return piSessionId.toLowerCase();
  const h = createHash3("sha256").update(piSessionId).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}
function emptyMessage(model) {
  return {
    role: "assistant",
    content: [],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: "stop",
    timestamp: Date.now()
  };
}
function createStatelessStreams(opts) {
  const runQuery = opts.queryFn ?? ((a) => sdkQuery(a));
  const dbg = makeDebug(opts);
  const fileFor = (sid) => getSessionPath(sid, opts.sessionDir, opts.claudeDir);
  const lock = createLocks();
  const now = opts.now ?? Date.now;
  const ttlMs = (opts.sessionTtlDays ?? 7) * 864e5;
  let lastSweep = -Infinity;
  const sweep = () => {
    const t = now();
    if (t - lastSweep < 36e5) return;
    lastSweep = t;
    try {
      const n = sweepIdle(dirname4(fileFor("00000000-0000-4000-8000-000000000000")), ttlMs, t);
      if (n) dbg(`idle sweep removed ${n} session file(s)`);
    } catch (e) {
      dbg(`idle sweep failed: ${e?.message ?? e}`);
    }
  };
  sweep();
  function streamSimple(model, context, options) {
    const stream = createAssistantMessageEventStream();
    const output = emptyMessage(model);
    const abort = new AbortController();
    let q;
    let aborted = false;
    let killed = false;
    const killQuery = () => {
      if (killed) return;
      killed = true;
      abort.abort();
      try {
        q?.close?.();
      } catch {
      }
    };
    const onAbort = () => {
      aborted = true;
      signalAbort();
      killQuery();
    };
    const t0 = Date.now();
    const round = { sessionId: "", promptKind: "", firstEventMs: void 0, stopReason: void 0, kill: void 0 };
    let guard;
    let release;
    let scratch;
    const throwawayFields = () => round.throwawayId ? { throwaway: true, throwawayId: round.throwawayId } : {};
    let signalAbort;
    const abortedP = new Promise((r) => {
      signalAbort = r;
    });
    options?.signal?.addEventListener("abort", onAbort, { once: true });
    if (options?.signal?.aborted) onAbort();
    const fail = (reason, message) => {
      output.stopReason = reason;
      output.errorMessage = message;
      stream.push({ type: "error", reason, error: output });
      stream.end();
    };
    void (async () => {
      try {
        if (options?.signal?.aborted) return fail("aborted", "aborted");
        const plan = planRound(context.messages);
        const tools = plan.toolsDeclared ? plan.tools : options?.tools ?? context.tools ?? [];
        const piSessionId = options?.sessionId;
        if (!piSessionId) return fail("error", "stateless provider: options.sessionId is required (one session file per pi session)");
        const sid = cliSessionId(piSessionId);
        round.sessionId = sid;
        const path2 = fileFor(sid);
        const toolNames = new Map(tools.map((t) => [t.name, `${MCP_TOOL_PREFIX}${t.name}`]));
        const served = /* @__PURE__ */ new Map();
        for (const t of tools) {
          served.set(`${MCP_TOOL_PREFIX}${t.name}`, t.name);
          served.set(`${MCP_TOOL_PREFIX}${t.name}`.toLowerCase(), t.name);
        }
        round.promptKind = plan.promptText ? "user" : plan.results.size ? "tool_results" : "continue";
        const effort = effortFor2(model, options?.reasoning);
        const thinking = thinkingFor(model, options?.reasoning);
        sweep();
        const isSideCall = () => !plan.importable.length && holdsConversation(path2);
        let sideCall = isSideCall();
        if (!sideCall) {
          const held = lock(sid);
          release = held.cancel;
          await Promise.race([held.acquired, abortedP]);
          if (aborted) return fail("aborted", "aborted");
          sideCall = isSideCall();
        }
        let runId = sid;
        if (sideCall) {
          release?.();
          runId = randomUUID();
          round.throwawayId = runId;
          scratch = fileFor(runId);
          dbg(`session ${sid}: request without history, file kept, running as throwaway ${runId}`);
        }
        const { anthropicMessages, sanitizedIds } = plan.importable.length ? convertPiMessages(plan.importable, toolNames) : { anthropicMessages: [], sanitizedIds: /* @__PURE__ */ new Map() };
        const build = () => {
          removeSessionFiles(path2);
          if (!plan.importable.length) return false;
          const session = createSession({ projectPath: opts.sessionDir, sessionId: sid, claudeDir: opts.claudeDir, model: opts.cliModelId?.(model) ?? model.id });
          session.importMessages(repairToolPairing(anthropicMessages));
          session.save();
          dbg(`built session ${sid} from ${plan.importable.length} messages`);
          return true;
        };
        const rebuild = (reason) => {
          dbg(`rebuilding session ${sid}: ${reason}`);
          return build();
        };
        let prompt;
        let resume = false;
        const firstUser = firstUserDigest(context.messages);
        if (!scratch && existsSync3(path2)) {
          const mapId = (id) => sanitizedIds.get(id) ?? id;
          const resultIds = [...plan.results.keys()].map(mapId);
          let reason = verifyAgainst(path2, logicalFromMessages(repairToolPairing(anthropicMessages), mapId), resultIds, firstUser);
          if (!reason && plan.results.size) {
            try {
              const patched = patchToolResults(path2, new Map([...plan.results].map(([k, v]) => [mapId(k), v])), { requireAll: true, beforeRename: opts.patchHook });
              if (patched.length < plan.results.size) reason = `denial record not found (${patched.length}/${plan.results.size})`;
              else dbg(`patched ${patched.length}/${plan.results.size} tool results`);
            } catch (e) {
              reason = `patch failed: ${e?.message ?? e}`;
            }
          }
          if (!reason) {
            try {
              const t = new Date(now());
              utimesSync(path2, t, t);
            } catch {
            }
          }
          resume = reason ? rebuild(reason) : true;
        } else if (!scratch) {
          resume = build();
        }
        if (!scratch) {
          try {
            saveFirstUser(path2, firstUser);
          } catch (e) {
            dbg(`first-message digest not saved: ${e?.message ?? e}`);
          }
        }
        if (plan.promptContent) {
          const content = plan.promptContent;
          prompt = (async function* () {
            yield { type: "user", message: { role: "user", content }, parent_tool_use_id: null, session_id: runId };
          })();
        } else prompt = plan.promptText ?? (opts.continuePrompt ?? CONTINUE_PROMPT);
        const mcpServers = tools.length ? { [MCP_SERVER_NAME]: createToolServer(MCP_SERVER_NAME, tools.map((t) => ({
          name: t.name,
          description: t.description,
          inputSchema: t.parameters,
          // Never reached: the PreToolUse hook denies every call before it runs.
          handler: async () => ({ content: [{ type: "text", text: DENY_REASON }], isError: true })
        }))) } : void 0;
        const options2 = {
          cwd: opts.sessionDir,
          env: childEnv(opts.env),
          model: opts.cliModelId?.(model) ?? model.id,
          ...resume ? { resume: sid } : { sessionId: runId },
          ...scratch ? { persistSession: false } : {},
          maxTurns: 1,
          tools: [],
          ...mcpServers ? { mcpServers } : {},
          hooks: { PreToolUse: [{ matcher: ".*", hooks: [async () => ({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: DENY_REASON } })] }] },
          permissionMode: "bypassPermissions",
          allowDangerouslySkipPermissions: true,
          settingSources: [],
          settings: { includeGitInstructions: false },
          systemPrompt: plan.system,
          includePartialMessages: true,
          abortController: abort,
          ...effort ? { effort } : {},
          // No reasoning level means thinking off; CC's default would turn it on.
          ...thinking ? { thinking } : {},
          // Opus hides thinking text unless asked; only for models that think.
          ...effort && model.reasoning ? { extraArgs: { "thinking-display": "summarized" } } : {},
          stderr: (data) => {
            for (const line of data.split(/\r?\n/)) if (line) dbg({ event: "cli_stderr", sessionId: sid, line });
          },
          ...opts.pathToClaudeCodeExecutable ? { pathToClaudeCodeExecutable: opts.pathToClaudeCodeExecutable } : {}
        };
        dbg({ event: "round_start", sessionId: sid, piSessionId, promptKind: round.promptKind, resume, model: options2.model, effort: effort ?? null, tools: tools.length, ...throwawayFields() });
        guard = makeGuard(opts.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS, opts.roundTimeoutMs ?? DEFAULT_ROUND_TIMEOUT_MS, (kind, ms) => {
          round.kill = kind;
          dbg({ event: "timeout", sessionId: sid, reason: kind, ms, afterMs: Date.now() - t0 });
          dbg({ event: "kill", sessionId: sid, reason: `${kind} timeout` });
          killQuery();
        });
        q = runQuery({ prompt, options: options2 });
        await consume(q, model, output, stream, { wasAborted: () => aborted, guard, served, round, t0, kill: killQuery, dbg });
      } catch (e) {
        if (aborted) return fail("aborted", "aborted");
        if (e instanceof BridgeError) {
          round.errorClass = e.errorClass;
          round.raw = e.raw;
        }
        fail("error", String(e?.message ?? e));
      } finally {
        guard?.dispose();
        killQuery();
        options?.signal?.removeEventListener("abort", onAbort);
        if (scratch) {
          try {
            removeSessionFiles(scratch);
          } catch (e) {
            dbg(`throwaway cleanup failed: ${e?.message ?? e}`);
          }
        }
        dbg({
          event: "round_end",
          sessionId: round.sessionId,
          promptKind: round.promptKind,
          ok: output.stopReason !== "error" && output.stopReason !== "aborted",
          stopReason: output.stopReason,
          sdkStopReason: round.stopReason ?? null,
          firstEventMs: round.firstEventMs ?? null,
          endMs: Date.now() - t0,
          usage: { input: output.usage.input, output: output.usage.output, cacheRead: output.usage.cacheRead, cacheWrite: output.usage.cacheWrite },
          kill: round.kill ?? null,
          error: output.errorMessage ?? null,
          errorClass: round.errorClass ?? null,
          errorRaw: round.raw ?? null,
          rateLimit: round.rateLimit ?? null,
          ...throwawayFields()
        });
        release?.();
      }
    })();
    return stream;
  }
  return {
    stream: streamSimple,
    streamSimple,
    /** Delete the session file for a pi session id, after any round running on it has finished. */
    async forget(piSessionId) {
      const sid = cliSessionId(piSessionId);
      const held = lock(sid);
      try {
        await held.acquired;
        try {
          deleteSession(sid, opts.sessionDir, opts.claudeDir);
        } catch {
        }
        removeSessionFiles(fileFor(sid));
      } finally {
        held.cancel();
      }
    },
    /** Nothing is held between calls. */
    dispose() {
    }
  };
}
async function consume(q, model, output, stream, cx) {
  const open = /* @__PURE__ */ new Map();
  const tools = /* @__PURE__ */ new Map();
  let pending = [];
  const held = [];
  const abandoned = /* @__PURE__ */ new Set();
  let started = false, sawToolUse = false, result = null, sdkStop;
  let sawStream = false, streamOpen = false, streamMsgId, streamBlockStart = 0;
  let usageSnapshot = null;
  let synthetic, assistantError;
  let reachedEnd = false;
  const ensureStart = () => {
    if (!started) {
      started = true;
      stream.push({ type: "start", partial: output });
    }
  };
  const piName = (name) => cx.served.get(name) ?? cx.served.get(name.toLowerCase());
  const resolveName = (name) => {
    const served = piName(name);
    if (served) return served;
    cx.dbg({ event: "unserved_tool", name, served: [...new Set(cx.served.values())] });
    return name.startsWith(MCP_TOOL_PREFIX) ? name.slice(MCP_TOOL_PREFIX.length) : name;
  };
  const startText = (kind, init, sig = "") => {
    ensureStart();
    const piIndex = output.content.length;
    output.content.push(kind === "text" ? { type: "text", text: init } : { type: "thinking", thinking: init, thinkingSignature: sig });
    stream.push({ type: `${kind}_start`, contentIndex: piIndex, partial: output });
    return { piIndex, kind };
  };
  const endText = (o) => {
    const b = output.content[o.piIndex];
    if (o.kind === "text") stream.push({ type: "text_end", contentIndex: o.piIndex, content: b.text, partial: output });
    else stream.push({ type: "thinking_end", contentIndex: o.piIndex, content: b.thinking, partial: output });
  };
  const announceTool = (t) => {
    ensureStart();
    const piIndex = output.content.length;
    const call = { type: "toolCall", id: t.id, name: t.name, arguments: t.input };
    output.content.push(call);
    sawToolUse = true;
    stream.push({ type: "toolcall_start", contentIndex: piIndex, partial: output });
    stream.push({ type: "toolcall_delta", contentIndex: piIndex, delta: JSON.stringify(t.input), partial: output });
    stream.push({ type: "toolcall_end", contentIndex: piIndex, toolCall: call, partial: output });
  };
  const flushPending = () => {
    const p = pending;
    pending = [];
    p.forEach(announceTool);
  };
  const abandon = (holdClosedCalls = false) => {
    for (const o of open.values()) {
      endText(o);
    }
    open.clear();
    tools.clear();
    if (holdClosedCalls) held.push(...pending);
    pending = [];
    for (let i = streamBlockStart; i < output.content.length; i++) abandoned.add(i);
    if (usageSnapshot) Object.assign(output.usage, usageSnapshot, { cost: { ...usageSnapshot.cost } });
    streamOpen = false;
  };
  const processAssistant = (msg) => {
    if (!msg?.content) return;
    if (msg.error) assistantError = String(msg.error);
    if (msg.model === "<synthetic>") {
      if (streamOpen) abandon();
      synthetic = msg.content.filter((b) => b.type === "text" && b.text).map((b) => b.text).join("\n") || "Claude Code reported a failure";
      return;
    }
    if (sawStream) {
      if (!msg.id || !streamMsgId || msg.id === streamMsgId) return;
      if (streamOpen) abandon();
    }
    for (const b of msg.content) {
      if (b.type === "text" && b.text) {
        const o = startText("text", b.text);
        stream.push({ type: "text_delta", contentIndex: o.piIndex, delta: b.text, partial: output });
        endText(o);
      } else if (b.type === "thinking" || b.type === "redacted_thinking") {
        const o = startText("thinking", b.thinking ?? "", b.signature ?? b.data ?? "");
        if (b.thinking) stream.push({ type: "thinking_delta", contentIndex: o.piIndex, delta: b.thinking, partial: output });
        endText(o);
      } else if (b.type === "tool_use") {
        announceTool({ id: b.id, name: resolveName(b.name), input: b.input ?? {} });
      }
    }
    if (msg.usage) updateUsage(output, msg.usage, model);
    if (msg.stop_reason) sdkStop = msg.stop_reason;
  };
  const handleStreamEvent = (ev) => {
    sawStream = true;
    switch (ev.type) {
      case "message_start":
        if (streamOpen) abandon(true);
        flushPending();
        streamOpen = true;
        streamMsgId = ev.message?.id;
        streamBlockStart = output.content.length;
        usageSnapshot = { ...output.usage, cost: { ...output.usage.cost } };
        if (ev.message?.usage) updateUsage(output, ev.message.usage, model);
        if (ev.message?.id) output.responseId = ev.message.id;
        break;
      case "content_block_start": {
        const b = ev.content_block ?? {};
        if (b.type === "text") open.set(ev.index, startText("text", ""));
        else if (b.type === "thinking" || b.type === "redacted_thinking") open.set(ev.index, startText("thinking", b.thinking ?? "", b.signature ?? b.data ?? ""));
        else if (b.type === "tool_use") {
          tools.set(ev.index, { id: b.id, name: resolveName(b.name), input: {}, json: "" });
        }
        break;
      }
      case "content_block_delta": {
        const d = ev.delta ?? {};
        const t = tools.get(ev.index);
        if (t && d.type === "input_json_delta") {
          t.json += d.partial_json;
          break;
        }
        const o = open.get(ev.index);
        if (!o) break;
        const block = output.content[o.piIndex];
        if (d.type === "text_delta") {
          block.text += d.text;
          stream.push({ type: "text_delta", contentIndex: o.piIndex, delta: d.text, partial: output });
        } else if (d.type === "thinking_delta") {
          block.thinking += d.thinking;
          stream.push({ type: "thinking_delta", contentIndex: o.piIndex, delta: d.thinking, partial: output });
        } else if (d.type === "signature_delta") block.thinkingSignature = (block.thinkingSignature ?? "") + d.signature;
        break;
      }
      case "content_block_stop": {
        const t = tools.get(ev.index);
        if (t) {
          tools.delete(ev.index);
          let input = {};
          try {
            input = t.json ? JSON.parse(t.json) : {};
          } catch {
            cx.dbg(`unparseable tool arguments for ${t.name}: ${t.json.slice(0, 200)}`);
          }
          pending.push({ id: t.id, name: t.name, input });
          break;
        }
        const o = open.get(ev.index);
        if (o) {
          open.delete(ev.index);
          endText(o);
        }
        break;
      }
      case "message_delta":
        if (ev.delta?.stop_reason) sdkStop = ev.delta.stop_reason;
        if (ev.usage) updateUsage(output, ev.usage, model);
        break;
      case "message_stop":
        flushPending();
        streamOpen = false;
        break;
    }
  };
  const it = q[Symbol.asyncIterator]();
  try {
    try {
      for (; ; ) {
        const r = await Promise.race([it.next(), cx.guard.rejection]);
        if (r.done) break;
        const m = r.value;
        cx.guard.touch();
        if (cx.round.firstEventMs === void 0) cx.round.firstEventMs = Date.now() - cx.t0;
        if (m.type === "stream_event" && !m.parent_tool_use_id) handleStreamEvent(m.event);
        else if (m.type === "assistant" && !m.parent_tool_use_id) processAssistant(m.message ? { ...m.message, error: m.error ?? m.message.error } : m);
        else if (m.type === "result") result = m;
        else if (m.type === "rate_limit_event") {
          const i = m.rate_limit_info;
          cx.round.rateLimit = { status: i?.status, overageInUse: i?.overageInUse };
        }
      }
      reachedEnd = true;
    } catch (e) {
      if (cx.guard.fired) throw cx.guard.fired;
      if (!result && !cx.wasAborted()) throw e;
      reachedEnd = true;
    }
  } finally {
    if (!reachedEnd) {
      cx.kill();
      try {
        void Promise.resolve(it.return?.()).catch(() => {
        });
      } catch {
      }
    }
  }
  if (cx.wasAborted()) throw new Error("aborted");
  if (cx.guard.fired) throw cx.guard.fired;
  const cutOff = [];
  for (const t of tools.values()) {
    let input;
    try {
      input = t.json ? JSON.parse(t.json) : void 0;
    } catch {
      input = void 0;
    }
    if (input && typeof input === "object" && !Array.isArray(input)) pending.push({ id: t.id, name: t.name, input });
    else cutOff.push(t.name);
  }
  tools.clear();
  if (cutOff.length) cx.dbg({ event: "tool_cut_off", names: cutOff });
  flushPending();
  if (cutOff.length) throw new Error(`Claude Code's stream was cut off in the middle of a tool call (${cutOff.join(", ")}); retry the request`);
  if (held.length && !sawToolUse) {
    cx.dbg(`rescued ${held.length} closed tool call(s) from an abandoned message (no retry re-emitted them): ${held.map((h) => `${h.name}#${h.id}`).join(", ")}`);
    held.forEach(announceTool);
  }
  for (const o of open.values()) {
    endText(o);
    abandoned.add(o.piIndex);
  }
  open.clear();
  tools.clear();
  if (abandoned.size) output.content = output.content.filter((_, i) => !abandoned.has(i));
  if (result?.usage) updateUsage(output, result.usage, model);
  cx.round.stopReason = sdkStop;
  if (synthetic !== void 0) throw roundError(synthetic, { code: assistantError, status: result?.api_error_status });
  const maxTurnsWithTool = result?.subtype === "error_max_turns" && sawToolUse;
  if (result && (result.is_error || result.subtype?.startsWith("error")) && !maxTurnsWithTool) {
    const msg = Array.isArray(result.errors) && result.errors.join("; ") || result.result || result.subtype;
    throw roundError(String(msg), { code: assistantError, status: result.api_error_status });
  }
  ensureStart();
  output.stopReason = sawToolUse ? "toolUse" : sdkStop === "max_tokens" ? "length" : "stop";
  stream.push({ type: "done", reason: output.stopReason, message: output });
  stream.end();
}

// src/stateless/index.ts
function createStatelessProvider(opts) {
  const streams = createStatelessStreams(opts);
  const detect = opts.checkAuth === false ? async () => "assumed" : opts.checkAuth ?? cachedLoginDetector();
  const authResult = async () => {
    const source = await detect();
    return source ? { auth: { apiKey: "not-used" }, source: source === "assumed" ? OAUTH_SOURCE : `${OAUTH_SOURCE}: ${source}` } : void 0;
  };
  const provider = createProvider({
    id: opts.id ?? "claude-stateless",
    name: opts.name ?? "Claude (subscription via Agent SDK, stateless)",
    // pi-ai requires `auth`; credentials are ambient (the claude child finds the OAuth login itself).
    auth: { apiKey: { name: "Claude Code OAuth login (ambient)", check: async () => {
      const r = await authResult();
      return r ? { source: r.source, type: "api_key" } : void 0;
    }, resolve: authResult } },
    models: opts.models,
    api: { stream: streams.stream, streamSimple: streams.streamSimple }
  });
  return { provider, forget: streams.forget, dispose: streams.dispose };
}

// src/provider.ts
import { mkdirSync as mkdirSync3 } from "node:fs";
import { basename, dirname as dirname5, join as join5 } from "node:path";
import { getModels } from "@earendil-works/pi-ai/compat";
var PROVIDER_ID2 = "claude-subscription";
var NO_TOOL_SEARCH = { ENABLE_TOOL_SEARCH: "false" };
var FAMILY_ORDER = ["fable", "opus", "sonnet", "haiku"];
var rank = (id) => {
  const [, family, major, minor] = id.split("-");
  return { family, t: [Number(major) || 0, Number(minor) || 0] };
};
var ONE_M = /* @__PURE__ */ new Set([
  "claude-fable-5",
  "claude-fable-5-1",
  "claude-fable-5-2",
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
var claudeStatelessModels = (_ctx, id = PROVIDER_ID2) => buildSubscriptionModels(getModels("anthropic")).map((m) => ({ ...m, api: id, provider: id, baseUrl: id }));
var claudeStatelessPaths = (ctx, id = PROVIDER_ID2) => {
  const den = ctx.env.WOLF_DEN;
  if (!den) throw new Error(`${id}: WOLF_DEN is not set (wolfd sets it); refusing to put session files in the working directory`);
  const root = join5(dirname5(den), id, basename(den));
  return { sessionDir: join5(root, "sessions"), debugLogPath: join5(root, "debug.log") };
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
    mkdirSync3(sessionDir, { recursive: true });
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
var factory = makeStatelessFactory(PROVIDER_ID2);
var index_default = {
  apiVersion: 1,
  createProvider: (ctx) => factory(ctx),
  createEngineAdapter: ({ kit, env }) => new ClaudeAgentSdkAdapter({ kit, env }),
  models: (ctx) => claudeStatelessModels(ctx, PROVIDER_ID2),
  /** One picker entry; no price (a login token, not metered per token). */
  catalog: (ctx) => [
    {
      provider: PROVIDER_ID2,
      label: "Claude (subscription)",
      models: claudeStatelessModels(ctx, PROVIDER_ID2).map((m) => ({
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
  PROVIDER_ID2 as PROVIDER_ID,
  index_default as default
};
