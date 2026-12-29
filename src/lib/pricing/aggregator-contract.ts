// ============================================================
// /pricing の「Aggregator data contract（Price on request）」の枠（2026-11-30・正典 TEN_OUT_OF_TEN_SPEC A-Y・紙のみ）。
//
// 紙の上の契約枠。課金・決済の価格 ID・申込の画面は作らない。価格は出さない（Takeshi が決めるまで）。
// 各項目は「今ある（公開の口へのリンク）」と「準備中（まだ公開していない）」を分けて書き、無い物を在るように書かない。
// SLA（金銭の補償）は無い。SLO は値が決まってから公表する（C7）。
// 公開英語: we・em-dash・セミコロンを使わない。断定の語（every・all・never・only・always）を置かない（tests/claims-registry）。
// ============================================================
import { apiEndpointId } from "@/lib/docs/api-endpoints-toc";
import { SUPPORT_EMAIL } from "@/lib/support";
import { KEYLESS_DAILY_CHECK_LIMIT_LABEL } from "@/lib/keyless-daily/config";

export type ContractItemStatus = "available" | "planned";

export type ContractItem = {
  id: string;
  title: string;
  detail: string;
  status: ContractItemStatus;
  /** status が available のときの、今ある公開の口。 */
  href?: string;
  hrefLabel?: string;
};

export const AGGREGATOR_CONTRACT_TITLE = "Aggregator data contract";
/** 正典の「Contact us」。公開英語は us を使わないので「Price on request」にする。 */
export const AGGREGATOR_CONTRACT_PRICE_LABEL = "Price on request";
export const AGGREGATOR_CONTRACT_LEAD =
  "For catalogs, marketplaces and facilitators that list many x402 sellers and want vet402's purchase records for their own listings on a schedule. Single seller checks need no key and are free for the first " +
  KEYLESS_DAILY_CHECK_LIMIT_LABEL +
  " calls per IP each UTC day.";

export const AGGREGATOR_CONTRACT_ITEMS: readonly ContractItem[] = [
  {
    id: "priority",
    title: "Priority checks and re-buys for your catalog",
    detail:
      "The listings you name are checked first and bought again sooner when their last purchase gets old. The written commitment for how re-buys are scheduled will be linked here when it is published.",
    status: "planned",
  },
  {
    id: "feed",
    title: "Signed delivery feed",
    detail:
      "The delivery record per listing URL, method and paid chain, signed with Vet402-Signature. The public feed can be read today. A contract adds a daily and a 6-hour snapshot of your catalog.",
    status: "available",
    href: "/api/v1/delivery/sellers.json",
    hrefLabel: "GET /api/v1/delivery/sellers.json",
  },
  {
    id: "webhooks",
    title: "Webhooks",
    detail: "A POST to your endpoint when a listing's record changes.",
    status: "available",
    href: `/docs/api#${apiEndpointId("POST", "/api/v1/webhooks")}`,
    hrefLabel: "POST /api/v1/webhooks",
  },
  {
    id: "receipts",
    title: "Purchase receipts in bulk",
    detail: "A signed receipt for each purchase vet402 made on your listings, in one file.",
    status: "planned",
  },
  {
    id: "evidence",
    title: "Dispute evidence packs",
    detail: "The evidence for one purchase in the Kleros and ERC-8183 shapes vet402 already serves.",
    status: "available",
    href: `/docs/api#${apiEndpointId("GET", "/api/v1/evidence/:purchaseId")}`,
    hrefLabel: "GET /api/v1/evidence/{purchaseId}",
  },
  {
    id: "freeze",
    title: "Monthly freeze",
    detail: "Each closed month of the ledger is frozen and anchored, so a figure you cite can be checked later.",
    status: "available",
    href: "/reports",
    hrefLabel: "Monthly reports",
  },
  {
    id: "slo",
    title: "Published SLO",
    detail: "Target values for feed freshness and availability, published once they are set. Not set yet.",
    status: "planned",
  },
];

export const AGGREGATOR_CONTRACT_TERMS: readonly string[] = [
  "Price on request. No price is published for this contract yet, and nothing is billed from this page.",
  "No SLA. vet402 does not pay money back for missed targets. Targets will be published as an SLO, which is a goal and not a guarantee.",
  "vet402 measures and does not guarantee. A contract does not change how vet402 measures sellers or what it publishes about them. See the Integrity Terms.",
];

export const AGGREGATOR_CONTRACT_CONTACT_EMAIL = SUPPORT_EMAIL;
export const AGGREGATOR_CONTRACT_MAILTO = `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent("Aggregator data contract")}`;
