# Wallet presign buyer demo

A wallet posts the seller 402 body to `POST /api/v1/check/presign` and reads vet402's answer before signing. This example builds a warning screen model from that JSON and optionally compares accept `network` values with `GET /api/v1/policy/intent.json`. It does not sign or pay.

## CLI

```bash
cd examples/wallet-presign
npm ci
npx tsx src/cli.ts --file path/to/402.json
npx tsx src/cli.ts --url https://api.example.com/v1/paid/resource
```

`--origin` defaults to `https://vet402.com`. `--skip-policy` skips the intent.json lookup.

## Static demo page

```bash
npm run demo
```

Open http://localhost:4173 and pick a sample presign response (BLOCK, WARN, or ALLOW). The page uses local JSON only.

## Files

| File | Role |
| --- | --- |
| `src/presign.ts` | `presign(body402, { fetch, origin })` calls the key-less presign route |
| `src/warning.ts` | `warningFor(response)` maps presign JSON to wallet warning copy |
| `src/policy.ts` | `fetchPolicyIntent`, `policyNetworkLines` (intent allow networks) |
| `src/cli.ts` | Terminal warning screen from `--url` or `--file` |
| `demo/index.html` | Static pre-sign UI over `demo/sample-responses/*.json` |

## Presign field to warning level

| presign field | Warning level |
| --- | --- |
| `recommendation` = `BLOCK` | `stop` |
| `recommendation` = `WARN` | `caution` |
| `recommendation` = `ALLOW` and an accept whose `index` is in `matching_accepts` with `terms_match` true | `go`. The screen says which accept to sign. |
| `recommendation` = `ALLOW` with no such accept | `caution` |
| A go screen where an accept network has no allow row in `intent.json` (CLI) | `caution` |
| `recommendation` null, or a body or accept row with the wrong shape | `caution` |
| `not_in_catalog` true (often with null `recommendation`) | `caution` |

Each accept row adds a line from `scheme`, `network`, `asset`, `amount`, `pay_to`, `readable`, `terms_match`, and `reason_codes` when present.

## Latency

vet402 publishes presign timing at https://vet402.com/data/presign-latency.json. Read that file for current figures instead of hardcoding numbers here.

## Tests

```bash
npm test
npm run typecheck
```

Tests use mocked `fetch` only. They do not call production vet402 or sign transactions.