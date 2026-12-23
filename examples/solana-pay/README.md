# Solana Pay buyer demo

**What this demo will show:** An SVM buyer path that runs vet402's check on a Solana x402 URL before it signs or sends USDC.

**Status:** planned. This folder has no code yet, so there is nothing to run here.

## What runs today

- [`@vet402/sdk`](../../packages/sdk/README.md): `payOrRefuse` with a Solana `payee` and the `svm` option
- [`@vet402/mcp-server`](../../packages/mcp-server/README.md): `pay_if_trusted` with a Solana payer
