# Coinbase AgentKit buyer demo

**What this demo will show:** An AgentKit agent calls `vet402 check` (or `GET /api/v1/check`) before it spends on an x402 URL, and refuses when the recommendation is `BLOCK`.

**Status:** planned. This folder has no code yet, so there is nothing to run here.

## What runs today

- [`@vet402/agentkit`](../../packages/agentkit/README.md): an AgentKit action that checks and pays, built from this repository
- [`agentkit-spend-guard`](../agentkit-spend-guard): a runnable spend check for an agent wallet
