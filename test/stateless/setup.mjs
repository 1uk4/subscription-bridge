// Ported from pi-claude-bridge (https://github.com/elidickinson/pi-claude-bridge), tests/lib/setup.mjs.
// Copyright (c) 2026 Eli Dickinson. MIT License; full text in NOTICE.
// Imported first by each ported test: keeps them away from the real HOME and Claude state.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "stateless-home-"));
process.env.HOME = root;
process.env.USERPROFILE = root;
process.env.CLAUDE_CONFIG_DIR = join(root, "claude");
process.env.CLAUDE_BRIDGE_DEBUG_PATH = join(root, "claude-bridge.log");
process.on("exit", () => rmSync(root, { recursive: true, force: true }));
