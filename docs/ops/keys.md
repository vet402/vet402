# Signing keys: where they are and the plan to move them (A-L4 R7)

Status: plan only. Nothing in this file has been carried out. Moving or creating a key needs the owner's approval.

## Keys in use today

| Key | Algorithm | Signs | Where the private key lives | Public key |
|---|---|---|---|---|
| `VET402_RESPONSE_SIGNING_KEY` | Ed25519 (PKCS#8, base64) | `Vet402-Signature` on signed API routes, and purchase_receipt.v1 (prefix `vet402-purchase-receipt.v1.`) | Vercel environment variable (production) | `/.well-known/vet402-keys.json` (kid = first 16 hex of sha256 of the raw public key) |
| `VET402_RECEIPT_SIGNER_KEY` | secp256k1, EIP-191 | verdict receipts on check and decision, seller record receipts on kys | Vercel environment variable (production) | the `signer` address inside each receipt |

Purchase receipts reuse the response signing key. No key was added for them.

## Risks of the current setup

- Anyone with access to the Vercel project environment can read the private key.
- A leaked key can sign receipts that look like vet402's. The daily ledger root limits the damage for past days: a receipt that is not a line of its day's sealed payload is not one vet402 issued that day.
- One person operates vet402, so the owner of the Vercel account is the only control.

## Plan (P2, after approval)

1. Pick a key manager that can sign Ed25519 without exporting the key (for example a cloud KMS with Ed25519 support, or a signing service in front of an HSM). Record the monthly cost before choosing. A paid service needs the owner's approval.
2. Create the new key inside the key manager. Publish its public key in `vet402-keys.json` next to the current one before it signs anything.
3. Switch signing in `src/lib/signing/response-signature.ts` (`signBytesWithResponseKey` and `formatVet402SignatureHeader`) to call the key manager. Keep the environment variable path behind a flag for one release so the switch can be undone.
4. Move the current public key to `VET402_RESPONSE_SIGNING_PREVIOUS_PUBLIC_JWK` and keep it published for at least 30 days, as `docs/response-signatures.md` already describes for rotation. Old receipts keep the kid they were signed with.
5. Remove `VET402_RESPONSE_SIGNING_KEY` from Vercel after the 30 days.
6. Add valid_from and valid_until to each entry in `vet402-keys.json` so a reader can tell which key was in use on a day. This is a format change of a public file and ships with a changelog entry.

## Rotation without a key manager (until then)

Follow "Key rotation" in `docs/response-signatures.md`. Purchase receipts follow the same rule: a receipt names its key by `signature.kid`, and the previous public key stays in `vet402-keys.json` for at least 30 days.
