# Signing-key fingerprint off the website

Design only. No anchor transaction, no Zenodo upload, and no change to the anchor calldata format.

## What is published today

- Response and purchase-receipt signatures use one Ed25519 key. `src/lib/signing/response-signature.ts` sets `kid` to the first 16 hex characters of SHA-256 over the raw 32-byte public key.
- The site serves that public key at `/.well-known/vet402-keys.json` (`src/app/.well-known/vet402-keys.json/route.ts`). A party who can change the site or DNS can serve a different key.
- `cli/verify-proof.ts` pins signing keys and `ANCHOR_SIGNER`. A served key that disagrees with the pin is reported as a swap. The pin lives in the repository, which is the same operator's publish path as the site.
- The daily Base anchor writes `vet402-anchor:v1:<day>:<root>` and, since 2026-12-07, an optional `:commitments:<sha256>` (`src/lib/observatory/anchor-base.ts`). The signing-key fingerprint is not in that message. Verification still checks day, root, self-send, and signer. This design does not change that parser.

## What to add later

Publish the full SHA-256 of the raw public key (64 hex characters), not only the 16-character `kid`.

1. Anchor suffix, same idea as the commitments tag. A future message would be the current message plus `:signing-key:<64 hex>`. Old messages without the suffix stay valid, the way messages without `:commitments:` stay valid. `parseAnchorCalldata` would still return day and root. A new reader would return the fingerprint or null. Shipping that suffix means a code change and, when an anchor is sent, a mainnet transaction. Neither is in this change.
2. Zenodo. The next deposit of the public dataset includes a small text file, one record per key: `kid` (16 hex), `sha256` (64 hex of the raw public key), and the UTC day the operator is willing to stand behind. The operator publishes the deposit. This design does not upload it.

A verifier recomputes SHA-256 from the `x` field of `vet402-keys.json` and compares it to the anchor suffix or the Zenodo line. A mismatch means the site is serving a different key from the one published off the site. The CLI pin remains the check that does not need the site. The off-site copy is a second place to read the same fingerprint, not a replacement for the pin.

## Anchor custody (S8)

The anchor proves that `ANCHOR_SIGNER` signed that calldata. It does not, by itself, prove that the signer is still the operator if that key leaks. Keep `ANCHOR_BASE_SIGNER` separate from `OBSERVATORY_WALLET_PRIVATE_KEY` (see `docs/security/hot-wallet.md`). OpenTimestamps, or any other external timestamp, is not adopted here. Block time on Base stays the time signal the current anchor uses.
