// Bundles src/ into dist/index.js (ESM). Dependencies stay external: a host runs `npm ci --omit=dev`.
import { build } from "esbuild";
await build({ entryPoints: ["src/index.ts"], outfile: "dist/index.js", bundle: true, format: "esm", platform: "node", target: "node20", packages: "external", sourcemap: false });
