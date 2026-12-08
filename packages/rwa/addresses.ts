// RWA addresses with no imports, so dependency-light modules (src/lib/observatory/operator.ts)
// can name them without pulling viem or the payment code.

/**
 * The vet402 wallet that deployed RwaAnchor and sends the anchor txs (fixtures/rwa/anchor.json
 * `anchored_by`, packages/rwa/contracts/onchain.json `deployer`). Its key is RWA_ANCHOR_KEY.
 * It was also the paid lanes' payTo until 2026-12-08; it is no longer where payments go.
 */
export const ANCHOR_OPERATOR = "0x973cD8a91A771C2C04C6036888F8175D6b4F6227";

/**
 * Where both RWA paid lanes are paid (eip155:4663 USDG and eip155:8453 USDC), from the
 * 2026-12-08 17:37 JST owner decision: the owner-controlled wallet, the same one
 * GET /api/v1/paid/check is paid to. Amount, asset, network and facilitator did not change.
 */
export const RWA_PAY_TO = "0x6777E11fB0A7917b8110B7dab9188AA3F6D23986";
