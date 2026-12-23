# Circle USDC x402 buyer demo

**What this demo will show:** A buyer agent that picks a listing from Circle's x402 discovery catalog and checks delivery history with vet402 before it pays.

**Status:** planned. This folder has no code yet, so there is nothing to run here.

## What runs today

- [`vet402` package](../../packages/vet402/README.md): `check` and `payOrRefuse` for an x402 URL on Base
- [`x402-before-pay`](../x402-before-pay): the same check inside the official `@x402/fetch` client
