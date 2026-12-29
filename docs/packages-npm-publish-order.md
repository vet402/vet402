# npm publish order

Publish in this order, and wait until `npm view <name> version` shows each one before the next. `scripts/release-packages.mjs` uses the same order.

1. `@vet402/sdk@0.16.0`: depends on no other vet402 package. First version with `@vet402/sdk/wallet`.
2. `@vet402/middleware@0.5.4`: depends on no other vet402 package. Skip it when npm has this version.
3. `@vet402/mcp-server@0.6.0`: declares `"@vet402/sdk": "^0.16.0"` and `"vet402": "^0.1.10 || ^0.2.0"`. npm has a vet402 0.1.x already.
4. `vet402@0.2.0`: declares `"@vet402/sdk": "^0.16.0"` and `"@vet402/middleware": "^0.5.4"`. Its `setup` starts `@vet402/mcp-server@0.6.0`, so it goes last.

`npm publish` in `packages/vet402` first runs `scripts/check-release.mjs` (`prepublishOnly`). It stops when npm does not have that server version, or when a version of `@vet402/sdk` in the declared range has no `./wallet`. `npm publish <file>.tgz` runs no scripts, so before that run `node packages/vet402/scripts/check-release.mjs` by hand.

A package that is published before one it depends on cannot be installed: `npm install` finds no matching version. The site names exact versions (`/connect`, `/docs/safe-pay`, the home page), so merge the change of those numbers to `main` after all of them are on npm.

The root app pins `vendor/vet402-sdk-0.15.0.tgz`. Solana L1 settlement uses `src/lib/observatory/sol402-payer.ts` in this repo, not that tarball.
