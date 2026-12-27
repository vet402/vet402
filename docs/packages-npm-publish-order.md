# npm publish order

Publish in this order, and wait until `npm view <name> version` shows each one before the next. `scripts/release-packages.mjs` uses the same order.

1. `@vet402/sdk@0.15.1`: depends on no other vet402 package.
2. `@vet402/middleware@0.5.4`: depends on no other vet402 package.
3. `vet402@0.1.13`: declares `"@vet402/sdk": "^0.15.1"` and `"@vet402/middleware": "^0.5.4"`.
4. `@vet402/mcp-server@0.5.1`: declares `"@vet402/sdk": "^0.15.1"` and `"vet402": "^0.1.10"`.

A package that is published before one it depends on cannot be installed: `npm install` finds no matching version. The site names exact versions (`/connect`, `/docs/safe-pay`, the home page), so merge the change of those numbers to `main` after all four are on npm.

The root app pins `vendor/vet402-sdk-0.15.0.tgz`. Solana L1 settlement uses `src/lib/observatory/sol402-payer.ts` in this repo, not that tarball.
