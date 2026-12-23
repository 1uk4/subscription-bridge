// Loads the BUILT package through a Wolfpack checkout's real loadPlugins. Set WOLFPACK_REPO to a checkout (with packages built
// for dev); without it this file is not run. Run `npm run build` first.
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const repo = process.env.WOLFPACK_REPO;
const root = resolve(import.meta.dirname, "..");
const dir = mkdtempSync(join(tmpdir(), "sub-bridge-host-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe.skipIf(!repo || !existsSync(join(root, "dist/index.js")))("host loadPlugins", () => {
  it("registers both providers, the one-row catalog and the warm hook", async () => {
    const dest = join(dir, "subscription-bridge");
    mkdirSync(dest);
    cpSync(join(root, "package.json"), join(dest, "package.json"));
    cpSync(join(root, "dist"), join(dest, "dist"), { recursive: true });
    symlinkSync(join(root, "node_modules"), join(dest, "node_modules"));
    const host = (p: string) => import(/* @vite-ignore */ join(repo!, "packages/engine/src", p));
    const { loadPlugins, loadedPlugins, pluginCatalog, pluginLabel } = await host("plugins/index.ts");
    const { PROVIDER_FACTORIES } = await host("providers/index.ts");
    const { warmFor } = await host("providers/adapters/index.ts");

    await loadPlugins({ enabled: ["subscription-bridge"], dir, env: { CLAUDE_CODE_OAUTH_TOKEN: "t" } });

    expect(loadedPlugins().map((p: any) => [p.id, p.providers, p.engineProviders])).toEqual([
      ["subscription-bridge", ["claude-subscription"], ["claude-subscription-sdk"]],
    ]);
    expect(Object.keys(PROVIDER_FACTORIES)).toContain("claude-subscription");
    expect(pluginLabel("claude-subscription-sdk")).toBe("Claude (subscription)");
    const [cat] = pluginCatalog();
    expect(cat.provider).toBe("claude-subscription");
    expect(cat.models.length).toBeGreaterThan(0);
    expect(cat.models[0]).toMatchObject({ id: expect.any(String), label: expect.any(String), contextWindow: expect.any(Number) });
    expect(cat.models[0].price).toBeUndefined();
    expect(typeof warmFor("claude-subscription")).toBe("function");
    expect(typeof warmFor("claude-subscription-sdk")).toBe("function");
  });
});
