# Seller CI (unpaid L0 lint)

x402 sellers can run a check that follows vet402's public **L0** rules against their own URL in GitHub Actions or any CI, before traffic hits production. The command sends one unpaid request, reads the 402 payment wall, and optionally compares it to Bazaar fields you pass on the command line.

## What it does and does not do

| | Seller `lint` | Public `check` |
|---|---|---|
| Pays | No | No (reads past purchases) |
| Calls vet402.com | No | Yes |
| Writes the public ledger | No | No (read only) |
| Changes the public score | No | No |

vet402 does not charge sellers for `npx vet402 lint`. Public ALLOW, WARN and BLOCK still come only from vet402's own probes and purchases.

## Command

```bash
npx vet402 lint <url> [--method GET|POST] [--pay-to ADDR] [--network NET] [--price-amount AMT] [--price-asset ASSET] [--json]
```

Exit codes: **0** pass, **1** fail, **2** unverified (could not measure, for example the URL cannot be reached), **3** usage error.

The public probe counts an unreachable URL as a failed probe. In CI that usually means staging is down, so `lint` returns 2 and keeps the cause in the reason code (for example `l0_unverified_dns`).

Reason codes in the output match the public decision vocabulary (`l0_pass`, `l0_unverified`, `l0_unverified_single_fail`, `l0_unverified_<cause>`).

## GitHub Actions

See [`examples/seller-ci/`](../examples/seller-ci/) for a composite action (`uses: vet402/vet402/examples/seller-ci@main`) and a workflow stub. Point `url` at staging or production over **https** (or **http** on localhost only).

## SDK

```ts
import { sellerLint, sellerLintExitCode } from "@vet402/sdk";

const result = await sellerLint({
  url: process.env.STAGING_URL!,
  declare: {
    payTo: "0x…",
    network: "eip155:8453",
    priceAmount: "10000",
    priceAsset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
  },
});
process.exit(sellerLintExitCode(result));
```

`fetch` can be injected for tests. The default `fetch` only talks to the seller URL you pass in.

## Static code audit (local files)

Before deploy, scan the seller integration on disk. The command reads your tree only and sends nothing to vet402.com.

```bash
npx vet402 audit <path> [--live <url>] [--json]
```

Exit codes: **0** when no **high** static findings remain, **1** when at least one high finding is present, **3** usage error.

`--live` adds the unpaid `lint` probe from the previous section into the same report (that part sends one request to your URL).

Each finding names an id, severity, file and line, a one-line fix, and a link to the public fix-first or methodology page vet402 uses when a purchase fails that way.

The local MCP server (`@vet402/mcp-server`) exposes the same scan as tool `audit_seller_code`. The hosted MCP at vet402.com does not, so seller source never leaves your machine through MCP.

## Availability

`lint` ships in `vet402` 0.1.7 and later on npm, so `npx vet402 lint <url>` works without a local build. The library call above needs `@vet402/sdk` 0.10.5 or later.
