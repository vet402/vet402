# Seller CI (unpaid L0 lint)

Run an unpaid check that follows vet402's public L0 rules **on your own URL** before you ship. This path does **not** pay, does **not** write to the public ledger, and does **not** change the public score. vet402 does **not** charge sellers for this command.

## CLI

```bash
npx vet402 lint https://staging.example.com/v1/your-endpoint
```

Optional Bazaar cross-check (compare the live 402 to what you listed):

```bash
npx vet402 lint https://staging.example.com/v1/your-endpoint \
  --method GET \
  --pay-to 0xYourPayTo \
  --network eip155:8453 \
  --price-amount 10000 \
  --price-asset 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913
```

Exit codes:

| Code | Meaning |
|------|---------|
| 0 | L0 pass (valid 402 with readable accepts) |
| 1 | L0 fail (for example no 402 or accepts_invalid) |
| 2 | L0 unverified (for example the URL cannot be reached, timeout, TLS, rate limit) |
| 3 | Usage error |

The printed `reasons` use the same codes as the public decision API (for example `l0_pass`, `l0_unverified_single_fail`).

## GitHub Actions

Copy [`workflow.yml`](./workflow.yml) into `.github/workflows/` or call the composite action from your own workflow:

```yaml
- uses: vet402/vet402/examples/seller-ci@main
  with:
    url: https://staging.example.com/v1/your-endpoint
```

Set `url` to your staging or production endpoint. Store secrets in your repo, not in this example.

## SDK

```ts
import { sellerLint, sellerLintExitCode } from "@vet402/sdk";

const r = await sellerLint({ url: "https://staging.example.com/v1/x" });
process.exit(sellerLintExitCode(r));
```

The `lint` command needs `@vet402/sdk` 0.10.5 or later and reaches npm with the next `vet402` release after 0.1.6. Until then, build `packages/sdk` and `packages/vet402` from this repo and run `node packages/vet402/dist/cli.js lint <url>`.

Full spec: [docs/seller-ci.md](../../docs/seller-ci.md).
