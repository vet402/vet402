import type { TrustScoreResult } from "./api-client.js";

export function explainTrustScore(result: TrustScoreResult): string {
  const lines = [
    `Agent ID: ${result.agentId}`,
    `Wallet: ${result.wallet ?? "n/a"}`,
    `Trust score: ${result.trustScore}/100`,
    `Recommendation: ${result.recommendation}`,
    "",
    "Identity:",
    `  - Registered: ${result.signals.identity.registered ? "yes" : "no"}`,
    `  - Metadata URI present: ${result.signals.identity.hasMetadataUri ? "yes" : "no"}`,
    "",
    "Reputation:",
    `  - Feedback count: ${result.signals.reputation.feedbackCount}`,
    `  - Normalized score: ${result.signals.reputation.avgScore}`,
    `  - On-chain average: ${result.signals.reputation.onChainAvgScore}`,
    "",
    "Wallet:",
    `  - Age (days): ${result.signals.wallet.ageDays}`,
    `  - Transaction count: ${result.signals.wallet.txCount}`,
    `  - Burner wallet: ${result.signals.wallet.isBurner ? "yes" : "no"}`,
    "",
    "x402 settlement:",
    `  - Payments: ${result.signals.x402?.paymentCount ?? 0}`,
    `  - Unique days: ${result.signals.x402?.uniqueDays ?? 0}`,
    `  - Component score: ${result.signals.x402?.score ?? 50}`,
    "",
    "Data coverage:",
    `  - Owner indexer: ${result.dataCoverage?.ownerIndexer.status ?? "n/a"}` +
      (result.dataCoverage?.ownerIndexer.blocksBehind != null
        ? ` (${result.dataCoverage.ownerIndexer.blocksBehind} behind)`
        : ""),
    `  - Settlement rows: ${result.dataCoverage?.settlement.paymentRows ?? 0}`,
    `  - Wallet has settlement history: ${
      result.dataCoverage?.settlement.walletHasHistory ? "yes" : "no"
    }`,
    "",
    "Sybil:",
    `  - Risk: ${result.signals.sybil.risk}`,
    `  - Flags: ${result.signals.sybil.flags.length ? result.signals.sybil.flags.join(", ") : "none"}`,
    "",
    "Manual list:",
    `  - ${result.signals.manual.list}`,
    "",
    `Scored at: ${result.scoredAt}`,
    `Cache expires: ${result.cacheExpiresAt}`,
    "",
    result.disclaimer,
  ];

  return lines.join("\n");
}
