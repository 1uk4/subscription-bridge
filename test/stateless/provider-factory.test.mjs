import "./setup.mjs";
import { afterAll, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStatelessProvider } from "../../src/stateless/index.js";

const root = mkdtempSync(join(tmpdir(), "stateless-factory-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const MODEL = { id: "sonnet", api: "example", provider: "example", baseUrl: "example", name: "s", input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 1e5, maxTokens: 1e4, reasoning: false };
const ev = (event) => ({ type: "stream_event", event });

describe("createStatelessProvider", () => {
	it("streams one reply through the pi-ai provider it builds", async () => {
		const calls = [];
		const queryFn = (args) => {
			calls.push(args);
			return (async function* () {
				yield ev({ type: "message_start", message: { id: "m1", usage: { input_tokens: 1 } } });
				yield ev({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
				yield ev({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "hello" } });
				yield ev({ type: "content_block_stop", index: 0 });
				yield ev({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } });
				yield { type: "result", subtype: "success", is_error: false, usage: { input_tokens: 1, output_tokens: 1 } };
			})();
		};
		const sessionDir = join(root, "cwd");
		mkdirSync(sessionDir);
		const { provider, dispose } = createStatelessProvider({
			id: "example", models: [MODEL], sessionDir, claudeDir: join(root, "claude"), queryFn,
			env: { CLAUDE_CODE_OAUTH_TOKEN: "fake-token" },
			checkAuth: false, // the default probe looks for a real login
		});
		const msg = await provider.streamSimple(MODEL, { messages: [{ role: "user", content: "hi", timestamp: 1 }] }, { sessionId: "one" }).result();
		dispose();
		expect(msg.stopReason).toBe("stop");
		expect(msg.content).toMatchObject([{ type: "text", text: "hello" }]);
		expect(calls).toHaveLength(1);
		expect(calls[0].prompt).toBe("hi");
	});
});
