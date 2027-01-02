// How long a conversation's session file lives, seen through the factory the host calls. No subscription use.
import "./stateless/setup.mjs";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getSessionPath } from "cc-session-io";
import { afterEach, describe, expect, it } from "vitest";
import { fakeKit } from "./helpers.js";
import { claudeStatelessPaths, makeStatelessFactory } from "../src/provider.js";

const ID = "claude-subscription";
const MODEL = { id: "sonnet", api: ID, provider: ID, name: "s", cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 1e5, maxTokens: 1e4, reasoning: false };
const MARK = "kept-file-marker";

const roots: string[] = [];
afterEach(() => roots.splice(0).forEach((r) => rmSync(r, { recursive: true, force: true })));

const transcript = (prompt: string, first = "first task") => [
  { role: "system", content: prompt },
  { role: "user", content: first, timestamp: 1 },
  { role: "assistant", content: [{ type: "text", text: "done" }], api: ID, provider: ID, model: "sonnet", usage: {}, stopReason: "stop", timestamp: 2 },
  { role: "user", content: "again", timestamp: 3 },
];

function host() {
  const root = mkdtempSync(join(tmpdir(), "sessions-"));
  roots.push(root);
  const env = { WOLF_DEN: join(root, "den") };
  const calls: any[] = [];
  let retryForget!: (sid: string) => Promise<void>;
  const queryFn = (args: any) => {
    calls.push(args.options);
    return (async function* () {
      yield { type: "result", subtype: "success", is_error: false, usage: { input_tokens: 1, output_tokens: 1 } };
    })();
  };
  const kit = { ...fakeKit, withRoundRetry: (s: any, _: unknown, forget: typeof retryForget) => ((retryForget = forget), s) };
  const boot = () => makeStatelessFactory(ID)({ cwd: root, kit, env, seams: { [ID]: { queryFn, models: [MODEL] } } });
  const handle = boot();
  const round = async (sessionId: string, messages: unknown[]) => {
    await handle.provider.streamSimple(MODEL, { messages }, { sessionId }).result();
    return calls.at(-1);
  };
  const dir = claudeStatelessPaths({ env }).sessionDir;
  /** The session file a round resumed. */
  const fileOf = (options: any) => getSessionPath(options.resume, dir, process.env.CLAUDE_CONFIG_DIR);
  /** A record the verify rule skips: it survives a resume and is lost in a rebuild. */
  const mark = (file: string) => appendFileSync(file, `${JSON.stringify({ type: "user", isMeta: true, message: { role: "user", content: MARK } })}\n`);
  const kept = (file: string) => readFileSync(file, "utf8").includes(MARK);
  const hostForget = (sid: string) => (handle as { forget?: (id: string) => void }).forget?.(sid); // as the host calls it
  return { hostForget, boot, round, fileOf, mark, kept, dir, forgetForRetry: (sid: string) => retryForget(sid) };
}

/** Past any deletion already queued on the session's lock. */
const settle = () => new Promise((r) => setTimeout(r, 20));

describe("session files", () => {
  it("keeps a finished conversation's file after the host's forget, and sends the current prompt on resume", async () => {
    const h = host();
    const file = h.fileOf(await h.round("sub", transcript("old prompt")));
    h.mark(file);
    h.hostForget("sub");
    await settle();
    const next = await h.round("sub", transcript("new prompt"));
    expect(h.kept(file)).toBe(true);
    expect(next.systemPrompt).toEqual({ type: "custom", prompt: "new prompt", snapshot: false });
  });

  it("sweeps a file idle for more than a day, keeps a younger one, and rebuilds the swept one from the transcript", async () => {
    const h = host();
    const old = h.fileOf(await h.round("old", transcript("p")));
    const young = h.fileOf(await h.round("young", transcript("p")));
    h.mark(old);
    for (const [file, hours] of [[old, 25], [young, 23]] as const) {
      const t = new Date(Date.now() - hours * 3_600_000);
      utimesSync(file, t, t);
    }
    h.boot(); // the sweep runs when a provider is built
    expect([existsSync(old), existsSync(young)]).toEqual([false, true]);
    const next = await h.round("old", transcript("p"));
    expect(next.resume).toBeDefined();
    expect(readFileSync(old, "utf8")).toContain("first task");
    expect(h.kept(old)).toBe(false);
  });

  it("deletes the file at once when a round retry asks", async () => {
    const h = host();
    const file = h.fileOf(await h.round("sub", transcript("p")));
    await h.forgetForRetry("sub");
    expect(existsSync(file)).toBe(false);
  });

  it("never gives a kept file to another session, and rebuilds it when the same id brings another history", async () => {
    const h = host();
    const first = await h.round("sub", transcript("p"));
    const file = h.fileOf(first);
    h.mark(file);
    h.hostForget("sub");
    await settle();
    expect((await h.round("other", transcript("p"))).resume).not.toBe(first.resume);
    expect(h.kept(file)).toBe(true);
    // A compaction's summary or a new task: same shape, another first message.
    await h.round("sub", transcript("p", "summary of earlier work"));
    expect(h.kept(file)).toBe(false);
    expect(readFileSync(file, "utf8")).toContain("summary of earlier work");
  });
});
