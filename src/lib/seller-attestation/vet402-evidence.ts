import { isDelivered } from "@/lib/observatory/delivery";
import { isBoardResultUnseen, type SellerPageData, type ShownRow } from "@/lib/sellers/board";

export type Vet402EvidenceBlock = {
  settled: number;
  delivered: number;
  notDelivered: number;
  resultUnseen: number;
  inconclusive4xx: number;
};

const emptyBlock = (): Vet402EvidenceBlock => ({
  settled: 0,
  delivered: 0,
  notDelivered: 0,
  resultUnseen: 0,
  inconclusive4xx: 0,
});

function countShownRow(r: ShownRow, acc: Vet402EvidenceBlock): void {
  if (!r.signed) return;
  acc.settled++;
  if (r.bucket === "delivered") {
    acc.delivered++;
    return;
  }
  if (isBoardResultUnseen(r.bucket, r.facts)) {
    acc.resultUnseen++;
    return;
  }
  if (r.held === "settled_4xx") {
    acc.inconclusive4xx++;
    return;
  }
  acc.notDelivered++;
}

function countOtherChain(
  row: {
    status: string;
    httpStatusPaid: number | null;
    payloadNonEmpty?: boolean | null;
    asyncResultDelivered?: boolean | null;
  },
  acc: Vet402EvidenceBlock,
): void {
  if (row.status !== "settled") return;
  acc.settled++;
  if (isDelivered(row)) {
    acc.delivered++;
    return;
  }
  const http = row.httpStatusPaid;
  if (http === 202 || http === null) {
    acc.resultUnseen++;
    return;
  }
  if (typeof http === "number" && http >= 400 && http < 500) {
    acc.inconclusive4xx++;
    return;
  }
  acc.notDelivered++;
}

/** Host-level vet402 purchase counts aligned with check_my_x402_endpoint l1 (resolveSellerPage). */
export function vet402EvidenceFromSellerPage(page: SellerPageData): Vet402EvidenceBlock {
  if (page.kind === "none") return emptyBlock();
  const acc = emptyBlock();
  if (page.kind === "base") {
    for (const l of page.detail.listings) {
      for (const r of [l.latest, ...l.earlier]) if (r) countShownRow(r, acc);
      if (l.otherChain) countOtherChain(l.otherChain, acc);
    }
    return acc;
  }
  for (const l of page.other.listings) if (l.latest) countShownRow(l.latest, acc);
  return acc;
}