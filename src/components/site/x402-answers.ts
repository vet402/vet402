/**
 * 検索と回答エンジン向けの短い答え（2026-10-26）。
 *
 * 先頭の文は /faq の導入、新しい説明頁、public/llms.txt、/llms-full.txt が同じ配列を出す。
 * ここに無い数字は書かない。件数は台帳の読み（chain pages）だけが出す。
 * 公開文: 主語は vet402 か I（二人称複数不可）・セミコロン・ダッシュを使わない。断定語（every / only / never …）も使わない。
 */
import { SUPPORTED_CHAINS, type LaneChain } from "@/components/site/supported-chains-data";
import { publicChainLabel } from "@/lib/observatory/chains";

export const GUIDE_UPDATED = "2026-10-26";

function joinAnd(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")}, and ${items[items.length - 1]}`;
}

/** ハブ頁と llms.txt の先頭の文。SUPPORTED_CHAINS の lane から作る。 */
export function measuredChainsSentence(): string {
  const lanes = SUPPORTED_CHAINS.filter((row): row is LaneChain => row.kind === "lane");
  const bits = lanes.map((row) => {
    const name = publicChainLabel(row.chain);
    if (row.chain === "Tempo") return `${name} (${row.asset} over MPP, the Machine Payments Protocol)`;
    return `${name} (${row.asset} over x402)`;
  });
  return `vet402 measures ${joinAnd(bits)}.`;
}

/** 安定コイン頁の資産の並び。レーンの行から作る。 */
export function stablecoinAssetSentence(): string {
  const lanes = SUPPORTED_CHAINS.filter((row): row is LaneChain => row.kind === "lane");
  const usdc = lanes.filter((row) => row.asset === "USDC").map((row) => publicChainLabel(row.chain));
  const tempo = lanes.find((row) => row.chain === "Tempo");
  const rest = lanes
    .filter((row) => row.chain !== "Tempo" && row.asset !== "USDC")
    .map((row) => `${publicChainLabel(row.chain)} uses ${row.asset}`);
  const tempoBit = tempo ? `Tempo uses ${tempo.asset} over MPP (Machine Payments Protocol).` : "";
  return [`The pinned asset is USDC on ${joinAnd(usdc)}.`, tempoBit, `${rest.join(". ")}.`].filter(Boolean).join(" ");
}

export type AnswerPage = {
  question: string;
  /** 答えの頁。What is x402 は既存のブログ（新しい頁は作らない）。 */
  path: string;
  h1: string;
  title: string;
  description: string;
  /** 頁の先頭で言い切る文。2〜3 文。 */
  lead: readonly string[];
};

export const WHAT_IS_X402_LEAD = [
  "x402 is an HTTP 402 payment protocol for AI agents.",
  "A server answers 402 with payment terms, the caller pays on chain, often in USDC, and retries the request with proof of payment.",
] as const;

/** ブログの meta description。先導文そのものは 160 字を超えるので、頁の本文と llms には先導文を残す。 */
export const WHAT_IS_X402_SEO =
  "x402 is an HTTP 402 payment protocol for AI agents. The caller pays on chain, often in USDC, and retries with proof.";

export const STABLECOIN_PAYMENTS: AnswerPage = {
  question: "How do AI agents pay with stablecoins over x402?",
  path: "/x402/stablecoin-payments",
  h1: "How AI agents pay with stablecoins over x402",
  title: "How AI agents pay with USDC over x402",
  description:
    "An AI agent pays an x402 API by answering HTTP 402 and signing the stablecoin the terms name, often USDC. vet402 publishes the asset it paid.",
  lead: [
    "An AI agent pays an x402 API with a stablecoin by answering HTTP 402.",
    "The server returns payment terms that name an asset, often USDC, plus a network, an amount, and a recipient.",
    "The agent signs that transfer and retries the request with proof of payment.",
  ],
};

export const CHECK_SELLER: AnswerPage = {
  question: "How do you check an x402 seller before paying?",
  path: "/x402/check-a-seller",
  h1: "How to check an x402 API before paying",
  title: "How to check an x402 API before paying",
  description:
    "Check an x402 API before your agent pays: read the live 402 with no payment header, then see what vet402 got back from that URL.",
  lead: [
    "Check an x402 API before paying by calling it once without a payment header, reading PAYMENT-REQUIRED, then seeing whether vet402's own purchases from that URL delivered.",
    "A live 402 shows today's price and payTo. vet402's record shows whether past paid calls from that URL came back, and gives verified_terms to compare with the 402 in hand.",
    "If the 402 in hand names a different recipient, asset, network, or scheme, or a higher amount, that offer is different from the one that was delivered.",
    "The amount is in 6-decimal ledger units: multiply it by 10^12 on BNB Chain and by 10 on Stellar before comparing. On Hedera the amount is a dollar value and the 402 is in tinybars, so the two cannot be compared. On XRPL verified_terms is null. In both cases hold the payment and ask your user.",
  ],
};

export const CHAINS_HUB: AnswerPage = {
  question: "Which chains does vet402 measure for x402 and MPP payments?",
  path: "/x402/chains",
  h1: "x402 settlements by chain",
  title: "x402 settlements by chain: vet402 purchase counts",
  description:
    "Chains and assets vet402 measures, with Tempo on MPP (Machine Payments Protocol). Counts are vet402's own L1 purchases from the public ledger read.",
  lead: [
    measuredChainsSentence(),
    "Each count is vet402's own paid purchase on that chain. It is not ecosystem-wide settlement volume. A count appears when that ledger read has a row for the chain.",
  ],
};

/** llms.txt と /llms-full.txt が同じ順で出す問い。What is x402 は 2026-11-10 から主柱ページ /x402 へ（ブログは物語の版として残す）。 */
export const LLM_QUESTIONS: readonly AnswerPage[] = [
  {
    question: "What is x402?",
    path: "/x402",
    h1: "What is x402?",
    title: "What is x402?",
    description: WHAT_IS_X402_SEO,
    lead: WHAT_IS_X402_LEAD,
  },
  STABLECOIN_PAYMENTS,
  CHECK_SELLER,
  CHAINS_HUB,
];
