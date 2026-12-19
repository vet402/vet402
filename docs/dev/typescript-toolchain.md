# TypeScript toolchain (repo root and mcp-server)

vet402 upgraded compile-time checking to **TypeScript 7** (`@typescript/native`, the published `typescript@7` package with a platform binary) while keeping **TypeScript 6** (`@typescript/typescript6`) as the package named `typescript` for tools that load the compiler API.

## Two packages on purpose

| Role | npm name in devDependencies | Resolves to |
|------|-----------------------------|-------------|
| `tsc`, `npm run typecheck`, package `"build": "tsc"` | `@typescript/native` → `typescript@^7` | TS 7 native CLI |
| `eslint`, `typescript-eslint`, `require("typescript")` | `typescript` → `@typescript/typescript6@^6.0.2` | TS 6 compiler API (`tsc6` binary) |

**Merge gate:** `npm run typecheck` (TS 7) is the source of truth for types in this repo. `npm run lint` uses the TS 6 API via eslint peer ranges (`typescript-eslint` from `eslint-config-next` expects `typescript` below 6.1). A change that passes lint but fails typecheck (or the reverse) is a sign the two compilers disagree; fix the types or report upstream before merging.

This matches Microsoft's staged rollout: native `tsc` on 7, ecosystem tools still on the 6 API until peers widen.

## npm `npm:` aliases (not overrides)

Root `package.json` does **not** override the public `typescript` package for dependents. Only devDependencies use registry aliases:

- `"@typescript/native": "npm:typescript@^7"`
- `"typescript": "npm:@typescript/typescript6@^6.0.2"`

`packages/mcp-server` mirrors the same pair. All other workspaces depend on `"typescript": "^7"` and resolve to real `typescript@7.x` in their own lockfiles.

The root `overrides` block is unchanged by the TS 7 migration.

## Native binaries and CI / Vercel

`typescript@7` pulls **optional** platform packages (for example `@typescript/typescript-linux-x64`). `npm ci` on `ubuntu-latest` installs the optional dependency for the runner OS. Root `.npmrc` sets `ignore-scripts=true` (and CI sets `NPM_CONFIG_IGNORE_SCRIPTS=true`); that does **not** skip optional dependency installation, only lifecycle scripts.

- **GitHub Actions** (`.github/workflows/ci.yml`): `npm ci` then `npm run typecheck`, `npm run lint`, and `npm test` on Node 24. The production build job runs `npm run build` with `SKIP_CHAIN_READS=1`.
- **Vercel**: no custom `installCommand`; install reads root `.npmrc`. Production build is `next build` (SWC). TS 7 is not on the hot path for the Next bundle, but lockfile and install behavior match CI for dependency supply.

`tests/typescript-toolchain.test.ts` asserts the workflow steps and lockfile entries so refactors do not drop the native binary by accident.

## Published package `dist/`

Workspaces that publish (`packages/sdk`, `middleware`, `vet402`, `mcp-server`, `ai-sdk`, `langchain`, `agentkit`) compile with `"build": "tsc"` and commit `dist/`. After bumping `typescript` to ^7, run `npm run build --prefix <package>` (or `npm run release:packages -- --dry-run`) so JS and `.d.ts` reflect the same compiler. TS 7 may reformat declarations without changing emit JS; paired `.js` + `.d.ts` files should still be present for every entrypoint.

## typescript-eslint version

`typescript-eslint` may bump transitively when `eslint-config-next` is re-resolved (for example 8.63 → 8.76). Root eslint-related **direct** devDependencies are unchanged; only the lockfile tree moves. CI still runs full `npm run lint`.