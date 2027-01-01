# subscription-bridge

A provider plug-in for Wolfpack. It registers:

- a model provider, `claude-subscription`, that talks to Claude through the Claude Agent SDK using a Claude Code login token (`CLAUDE_CODE_OAUTH_TOKEN`);
- an engine adapter under the same id, `claude-subscription`, for the steps that run memory, consolidation and the KB sweep (structured extraction through the same SDK);
- a model-picker entry "Claude (subscription)" listing the models the provider serves (no prices);
- a `limits` hook that reports the plan limits (5 hours, week, per model).

It is built on `@anthropic-ai/claude-agent-sdk`. The stateless provider in `src/stateless/` is included here (taken from pi-claude-bridge, MIT; see NOTICE), not a dependency. It does not import any `@wolfpack/*` package: the host passes what it needs in `ctx.kit`.

## Install (on the host that runs the wolf)

`dist/` is committed, so a host needs no build step.

```sh
PLUGINS="${WOLFPACK_PLUGINS_DIR:-$WOLFPACK_HOME/plugins}"
git clone https://github.com/1uk4/subscription-bridge.git "$PLUGINS/subscription-bridge"
cd "$PLUGINS/subscription-bridge" && npm ci --omit=dev
```

Then:

1. Make `CLAUDE_CODE_OAUTH_TOKEN` available to the wolf (and to hubd if it runs memory steps). `WOLF_DEN` (set by wolfd) tells the provider where to keep its state, under `<dirname(WOLF_DEN)>/claude-subscription/<basename(WOLF_DEN)>/`. `PATH` and `HOME` are passed through to the `claude` child.
2. wolf.yaml: `plugins: [subscription-bridge]`, and point models at the plug-in's ids: every tier (main, smart and fast) gets `provider: claude-subscription`. One id serves both roles: subagents run on the tier's model provider, memory and the KB sweep on its engine adapter.
3. hubd: set `HUBD_PLUGINS=subscription-bridge` (comma-separated for several).

Loading fails with a message naming the plug-in if the token is missing or an id clashes.

## Plan limits

The hook runs a `claude` child with `CLAUDE_CODE_OAUTH_TOKEN`, `ANTHROPIC_API_KEY` and `ANTHROPIC_AUTH_TOKEN` removed, because the CLI reports no plan limits with them. It therefore reads **the Claude Code login of the user the host runs as** (`claude` then `/login`), which may be a different account from the token's. Without a login the reading is `unavailable`. Like any `claude` run, it may refresh that login's stored access token. No prompt is sent. The SDK method is experimental: re-check it when bumping the SDK.

## Requirements

- A wolfpack with plug-in toolkit support (`ctx.kit`).
- Session files kept by the old built-in provider's state dir do not carry over: this provider keeps its own state under `<dirname(WOLF_DEN)>/claude-subscription/<basename(WOLF_DEN)>/`, so earlier conversations start fresh.
- The engine adapter's `claude` child gets the plug-in env (the manifest's `requiredEnv` and `optionalEnv`, which include `PATH`, `HOME`, proxy and certificate variables). SDK lookup still reads `NODE_PATH` from the host process.
- The manifest declares `"ownCredentials": true`, so a wolfpack that honours it starts wolves whose tiers all run on this provider without the Pack's `ANTHROPIC_API_KEY`. The engine adapter also removes API credentials from the `claude` child's env, so the key is never used either way.

## Develop

```sh
npm ci
npm run build        # esbuild: src/ -> dist/index.js (commit dist)
npm run typecheck
npm test
WOLFPACK_REPO=/path/to/wolfpack-checkout npm test   # also loads the built dist through the host's loadPlugins
```



## Licence

AGPL-3.0-or-later, like the Wolfpack code it was extracted from. See LICENSE and NOTICE.
