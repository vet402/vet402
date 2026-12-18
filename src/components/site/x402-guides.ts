/**
 * 購入レーンの説明頁（2026-10-26）。
 *
 * チェーンの集合は supported-chains-data の lane 行だけ。件数は頁が台帳から読む。
 * ここには件数を書かない。公開文: we/our/us・セミコロン・ダッシュを使わない。
 * 結び付けと再読の文は settlement-verify*.ts の手順から引く。CAIP-2 は chainNetwork。
 */
import { SUPPORTED_CHAINS, type LaneChain } from "@/components/site/supported-chains-data";
import { chainNetwork, publicChainLabel } from "@/lib/observatory/chains";

export type GuideChain = {
  slug: string;
  /** chainLabel() の結合キー。表示名は publicName。 */
  chain: string;
  publicName: string;
  asset: string;
  caip2: string;
  /** false のとき vet402 は diagnose で読むだけで L1 購入レーンが無い。 */
  l1Lane: boolean;
  /** H1 と Article の headline。 */
  headline: string;
  /** 購入を決済へ結ぶ材料。 */
  tie: string;
  /** 再読が何を合わせるか。 */
  reread: string;
  /** 頁の先頭 2 文。 */
  lead: readonly [string, string];
  title: string;
  description: string;
  /** Article datePublished when this guide shipped after GUIDE_UPDATED (read-only chains). */
  guidePublished?: string;
};

const EVM_TIE = "The purchase is tied to its settlement by the EIP-3009 authorization nonce.";
const EVM_REREAD = "The re-read matches that nonce on the transfer.";

const FACTS: Record<string, { tie: string; reread: string }> = {
  Base: { tie: EVM_TIE, reread: EVM_REREAD },
  Arc: {
    tie: EVM_TIE,
    reread: `${EVM_REREAD} A purchase through Circle Gateway has no transfer of its own: Circle's Gateway API names the batch for the nonce, and vet402 checks the buyer's debit in that batch.`,
  },
  Celo: { tie: EVM_TIE, reread: EVM_REREAD },
  Arbitrum: { tie: EVM_TIE, reread: EVM_REREAD },
  BSC: { tie: EVM_TIE, reread: EVM_REREAD },
  Avalanche: { tie: EVM_TIE, reread: EVM_REREAD },
  Solana: {
    tie: "The purchase is tied to its settlement by a memo written on the transaction.",
    reread: "The re-read matches that memo.",
  },
  Tempo: {
    tie: "The purchase is tied to its settlement by the indexed memo of a TIP-20 TransferWithMemo.",
    reread: "The re-read matches that memo.",
  },
  XRPL: {
    tie: "The purchase is tied to its settlement by the hash of the signed blob.",
    reread: "The re-read matches that hash.",
  },
  "stellar:pubnet": {
    tie: "The purchase is checked on the payer, the payee, the amount, and the asset.",
    reread: "The re-read checks the payer, the payee, the amount, and the asset. The row is published in the amount and payee tier.",
  },
};

const LEADS: Record<string, readonly [string, string]> = {
  Base: ["vet402 measures x402 payments on Base.", "The pinned settlement asset on Base is USDC."],
  Solana: ["vet402 measures x402 payments on Solana.", "The pinned settlement asset on Solana is USDC."],
  Tempo: [
    "vet402 measures agent payments on Tempo over MPP (Machine Payments Protocol).",
    "The pinned settlement asset on Tempo is USDC.e.",
  ],
  XRPL: [
    "vet402 measures x402 payments on XRPL.",
    "The pinned settlement asset on XRPL is RLUSD, and settlement goes through the t54 facilitator.",
  ],
  Arc: ["vet402 measures x402 payments on Arc.", "The pinned settlement asset on Arc is USDC."],
  Celo: ["vet402 measures x402 payments on Celo.", "The pinned settlement asset on Celo is USDC."],
  "stellar:pubnet": ["vet402 measures x402 payments on Stellar.", "The pinned settlement asset on Stellar is USDC."],
  Arbitrum: ["vet402 measures x402 payments on Arbitrum One.", "The pinned settlement asset on Arbitrum One is USDC."],
  BSC: ["vet402 measures x402 payments on BNB Chain.", "The pinned settlement asset on BNB Chain is USD1."],
  Avalanche: ["vet402 measures x402 payments on Avalanche C-Chain.", "The pinned settlement asset on Avalanche C-Chain is USDC."],
  Polygon: [
    "vet402 reads x402 on Polygon through diagnose.",
    "vet402 does not purchase on Polygon yet. Pinned USDC and JPYC are recognized for display.",
  ],
  Kaia: [
    "vet402 reads x402 on Kaia through diagnose.",
    "vet402 does not purchase on Kaia yet. Pinned JPYC is recognized for display.",
  ],
  JPYC: [
    "vet402 recognizes pinned JPYC on Ethereum, Polygon, Avalanche C-Chain, and Kaia.",
    "vet402 quotes JPYC in 18-decimal atomic units and does not purchase with JPYC yet.",
  ],
};

const READ_GUIDE_FACTS: Record<string, { tie: string; reread: string }> = {
  Polygon: {
    tie: "Diagnose reads the 402 and checks the pinned native USDC or JPYC contract on eip155:137.",
    reread: "vet402 does not re-read a purchase settlement on Polygon because L1 purchases on Polygon are not enabled yet.",
  },
  Kaia: {
    tie: "Diagnose reads the 402 and checks the pinned JPYC contract on eip155:8217.",
    reread: "vet402 does not re-read a purchase settlement on Kaia because L1 purchases on Kaia are not enabled yet.",
  },
  JPYC: {
    tie: "Diagnose reads the 402 and checks the pinned JPYC contract on the named EVM network.",
    reread: "vet402 does not re-read a JPYC purchase because JPYC is read-only in diagnose today.",
  },
};

function slugOf(label: string): string {
  return label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

function headlineOf(row: LaneChain, publicName: string): string {
  if (row.chain === "Tempo") return `Agent payments on Tempo over MPP (${row.asset})`;
  return `x402 payments on ${publicName} (${row.asset})`;
}

// 2026-10-31 SEO: the description was the headline plus CAIP-2 (45 to 100 characters, measured on production).
// It now says what vet402 measures on that chain and the asset it settles in, from the page's own lead
// sentences and the lane's asset. A lead that names who settles (XRPL: the t54 facilitator) keeps that fact.
// 2026-11-29 SEO: production descriptions were 76 to 120 characters and did not say what the page holds.
// They now name it (purchase counts, sellers that delivered, an FAQ) when that still fits in 160.
const DESCRIPTION_CONTENTS = ": purchase counts, sellers that delivered, and an FAQ";
function descriptionOf(lead: readonly [string, string], asset: string, caip2: string): string {
  const via = lead[1].match(/settlement goes through (.+)\.$/)?.[1];
  const head = `${lead[0].replace(/\.$/, "")}, settled in ${asset}${via ? ` through ${via}` : ""}`;
  const withContents = `${head}${DESCRIPTION_CONTENTS} (CAIP-2 ${caip2}).`;
  const text = withContents.length <= 160 ? withContents : `${head} (CAIP-2 ${caip2}).`;
  if (text.length > 160) throw new Error(`x402 guide description is ${text.length} characters for ${caip2}`);
  return text;
}

function readDescriptionOf(lead: readonly [string, string], asset: string, caip2: string): string {
  const head = `${lead[0].replace(/\.$/, "")}, settled in ${asset}`;
  const withNote = `${head}. ${lead[1].replace(/\.$/, "")} (CAIP-2 ${caip2}).`;
  const short = `${head} (CAIP-2 ${caip2}).`;
  const text = withNote.length <= 160 ? withNote : short.length <= 160 ? short : withNote;
  if (text.length > 160) throw new Error(`x402 read guide description is ${text.length} characters for ${caip2}`);
  if (text.length < 60) throw new Error(`x402 read guide description is ${text.length} characters for ${caip2}`);
  return text;
}

const LANE_GUIDE_CHAINS: GuideChain[] = SUPPORTED_CHAINS.filter((row): row is LaneChain => row.kind === "lane").map(
  (row) => {
    const lead = LEADS[row.chain];
    const facts = FACTS[row.chain];
    if (!lead) throw new Error(`x402 guide lead missing for lane ${row.chain}`);
    if (!facts) throw new Error(`x402 guide facts missing for lane ${row.chain}`);
    if (!lead[1].includes(row.asset)) throw new Error(`x402 guide asset drifted for ${row.chain}`);
    const publicName = publicChainLabel(row.chain);
    const caip2 = chainNetwork(row.chain);
    if (!caip2) throw new Error(`x402 guide CAIP-2 missing for lane ${row.chain}`);
    const headline = headlineOf(row, publicName);
    return {
      slug: slugOf(publicName),
      chain: row.chain,
      publicName,
      asset: row.asset,
      caip2,
      l1Lane: true,
      headline,
      tie: facts.tie,
      reread: facts.reread,
      lead,
      title: headline,
      description: descriptionOf(lead, row.asset, caip2),
    };
  },
);

const READ_GUIDE_CHAINS: GuideChain[] = [
  (() => {
    const chain = "Polygon";
    const lead = LEADS[chain];
    const facts = READ_GUIDE_FACTS[chain];
    if (!lead || !facts) throw new Error("x402 read guide missing for Polygon");
    const publicName = publicChainLabel(chain);
    const caip2 = chainNetwork(chain)!;
    const headline = `x402 on ${publicName} (read-only)`;
    return {
      slug: "polygon",
      chain,
      publicName,
      asset: "USDC",
      caip2,
      l1Lane: false,
      headline,
      tie: facts.tie,
      reread: facts.reread,
      lead,
      title: headline,
      description: readDescriptionOf(lead, "USDC", caip2),
      guidePublished: "2026-12-18",
    };
  })(),
  (() => {
    const chain = "Kaia";
    const lead = LEADS[chain];
    const facts = READ_GUIDE_FACTS[chain];
    if (!lead || !facts) throw new Error("x402 read guide missing for Kaia");
    const publicName = publicChainLabel(chain);
    const caip2 = chainNetwork(chain)!;
    const headline = `x402 on ${publicName} (read-only)`;
    return {
      slug: "kaia",
      chain,
      publicName,
      asset: "JPYC",
      caip2,
      l1Lane: false,
      headline,
      tie: facts.tie,
      reread: facts.reread,
      lead,
      title: headline,
      description: readDescriptionOf(lead, "JPYC", caip2),
      guidePublished: "2026-12-18",
    };
  })(),
  (() => {
    const chain = "JPYC";
    const lead = LEADS[chain];
    const facts = READ_GUIDE_FACTS[chain];
    if (!lead || !facts) throw new Error("x402 read guide missing for JPYC");
    const caip2 = "eip155:1";
    const headline = "JPYC in x402 challenges (read-only)";
    return {
      slug: "jpyc",
      chain,
      publicName: "JPYC",
      asset: "JPYC",
      caip2,
      l1Lane: false,
      headline,
      tie: facts.tie,
      reread: facts.reread,
      lead,
      title: headline,
      description: readDescriptionOf(lead, "JPYC", caip2),
    };
  })(),
];

export const GUIDE_CHAINS: GuideChain[] = [...LANE_GUIDE_CHAINS, ...READ_GUIDE_CHAINS];

export function guideChainBySlug(slug: string): GuideChain | undefined {
  return GUIDE_CHAINS.find((c) => c.slug === slug);
}
