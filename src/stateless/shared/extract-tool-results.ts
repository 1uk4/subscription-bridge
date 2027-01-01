// From pi-claude-bridge (https://github.com/elidickinson/pi-claude-bridge), src/extract-tool-results.ts (the result types only).
// Copyright (c) 2026 Eli Dickinson. MIT License; full text in NOTICE.
export type McpContent = Array<
	| { type: "text"; text: string }
	| { type: "image"; data: string; mimeType: string }
>;

export interface McpResult {
	content: McpContent;
	isError?: boolean;
	toolCallId?: string;
	[key: string]: unknown;
}
