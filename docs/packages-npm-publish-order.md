# npm publish order

Publish in this order, and wait until `npm view <name> version` shows each one before the next. `scripts/release-packages.mjs` uses the same order.

1. `@vet402/sdk@0.16.0`: depends on no other vet402 package. First version with `@vet402/sdk/wallet`.
2. `@vet402/middleware@0.5.4`: depends on no other vet402 package. Skip it when npm has this version.
3. `vet402@0.2.0` with `npm publish --ignore-scripts=false --tag next`: declares `"@vet402/sdk": "^0.16.0"` and `"@vet402/middleware": "^0.5.4"`. Under `next`, because its `setup` starts `@vet402/mcp-server@0.6.0`, which npm does not have yet.
4. `@vet402/mcp-server@0.6.0` with `npm publish --ignore-scripts=false`: declares `"@vet402/sdk": "^0.16.0"` and `"vet402": "^0.2.0"`.
5. `node packages/vet402/scripts/check-release.mjs --latest`, then `npm dist-tag add vet402@0.2.0 latest`. From here `npx vet402@latest` is the new version.

`npm publish` in `packages/vet402` first runs `scripts/check-release.mjs` (`prepublishOnly`). It stops when a version of `@vet402/sdk` in the declared range has no `./wallet`, or when npm does not have that server version and the tag is not `next`.

`npm publish` in `packages/vet402` and `packages/mcp-server` also makes `npm-shrinkwrap.json` (`prepack`, `scripts/npm-shrinkwrap.mjs`): the exact versions, with their hashes, of `package-lock.json` in the package and in the vet402 packages it depends on, which the tests ran with. It stops when one is missing, when a version is another one or a package is in none of them, or when a hash of a vet402 package differs from npm. The file is in the tarball and not in git. So publish from the folder, not from a `.tgz` made before: `npm publish <file>.tgz` runs no scripts. After publishing, `npm view <name>@<version> _hasShrinkwrap` answers `true`, and `check-release.mjs --latest` stops when it does not. Both need `--ignore-scripts=false`: the `.npmrc` at the root sets `ignore-scripts=true`, and `npm run` hands it down. `release-packages.mjs` passes the flag. A fix in a dependency reaches users with the next release of these two packages.

When `npm run release:packages` stops after a package is out, do not start it again: npm refuses a version that it already has, so it would stop at the first package. Ask `npm view <name>@<version> version` for each of the four, then go on by hand from the first one that npm does not have, with the commands above, in that package's folder. Step 5 always comes last.

A package that is published before one it depends on cannot be installed: `npm install` finds no matching version. The site names exact versions, and the packages and those numbers are in one pull request. Order:

1. Publish the four packages from the commit of that pull request, with nothing merged yet.
2. When `check-release.mjs --latest` has passed and `latest` is moved, merge the pull request to `main` at once. Merged before that, the site names versions that npm does not have.
3. When the publishing stops in the middle, do not merge. The site stays on the versions that npm has.

The root app pins `vendor/vet402-sdk-0.15.0.tgz`. Solana L1 settlement uses `src/lib/observatory/sol402-payer.ts` in this repo, not that tarball.
