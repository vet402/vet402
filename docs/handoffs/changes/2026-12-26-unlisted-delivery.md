## 2026-12-26 掲載の無いチェーンで届いた購入を network_unmatched に添える

- `src/lib/answer/delivered-on-network.ts` が resource_id と CAIP-2 で最新の届いた購入 1 件を読む（`deliveredPredicate`・`publicPurchaseVisible`）。`checkSeller` と `resources/{id}/decision` の network_unmatched だけ `delivered_on_network` を付ける。note の文は `checkSeller`（鍵なし check・MCP）だけで、decision の答えには note の欄が無い。
- 型: `deliveredOnNetworkSchema`（`src/lib/mcp/schemas.ts`）、`docs/openapi.yaml`・`data/listings/openapi.json`・MCP `check_x402_seller` 説明。
- 試験: `tests/unlisted-delivery.pg.test.ts`（設計表）、`tests/unlisted-delivery.test.ts`、`scripts/test-mutations-unlisted-delivery.mjs`（U01–U07）。packages・SDK・middleware は未変更（欄は読まない）。