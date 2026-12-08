// ============================================================
// ERC-8004 段階 C: 鎖の外のフィードバック JSON（ars-evidence/0.1 互換）。
// 読みは DB のみ。鎖への書き込みはしない。
// ============================================================
import { createHash } from "node:crypto";
import { ERC8004_ADDRESSES } from "@/lib/chain/config";
import { heldReasonOf, isDelivered, isUnwatchedPaidAnswer } from "@/lib/observatory/delivery";
import { l2ReadingOf } from "@/lib/observatory/l2-check";
import { sellerHostOfResourceKey } from "@/lib/sellers/host";
import { parseErc8004AgentCaip } from "@/lib/observatory/erc8004-export-agent";
import { pickRepresentativeTxRow } from "@/lib/erc8004-check/representative-tx";

export const ERC8004_FEEDBACK_SCHEMA = "ars-evidence/0.1" as const;

/**
 * Weekly JSON includes top-level proofOfPayment from this ISO week onward.
 * Weeks through 2026-W46 must stay byte-identical — on-chain feedbackHash for vet402 attestments depends on it.
 */
export const ERC8004_WEEKLY_PROOF_OF_PAYMENT_FROM_WEEK = "2026-W47" as const;

/**
 * 2026-12-08（規則 2026-12-08.1 の残り R3-2）: この ISO 週から、settled で 202 Accepted か HTTP の答えが無い行
 * （vet402 が結果を見届けていない）を outcome "result_unseen" にし、率の分母から外す。
 * それより前の週（2026-W46 は鎖に feedbackHash を送り済み・Base の書き手の nonce 10 = W46 の 10 件、12/08 読み取り）は
 * 出力を 1 バイトも変えない（"not_delivered" のまま・population に resultUnseen を足さない）。
 * 境目は 2026-W50（2026-12-07 の週・12/08 執行部の判断）。W50 はまだ鎖に送っていない週なので、送る前に正しい数え方にする。
 * 鎖の feedbackHash と食い違わないよう、送った週（W46）とそれより前の週には掛からないようにする。
 * 取りに行って届いた 202 は、規則 2026-12-08.2 の発効（12/08 06:00Z）より後の印だけ数える（asyncMetaDeliveredSql）。
 */
export const ERC8004_RESULT_UNSEEN_FROM_WEEK = "2026-W50" as const;

function isoWeekParts(week: string): { year: number; ww: number } | null {
  const m = /^(\d{4})-W(\d{2})$/.exec(week.trim());
  if (!m) return null;
  const ww = Number(m[2]);
  if (ww < 1 || ww > 53) return null;
  return { year: Number(m[1]), ww };
}

export function isoWeekAtOrAfter(week: string, fromWeek: string): boolean {
  const a = isoWeekParts(week);
  const b = isoWeekParts(fromWeek);
  if (!a || !b) return false;
  if (a.year !== b.year) return a.year > b.year;
  return a.ww >= b.ww;
}

/** Representative purchase row for weekly proofOfPayment (matches erc8004-check rollup path). */
export function representativeWeeklyProofRow(
  rows: readonly PurchaseFeedbackRow[],
  agentCaip?: string,
): PurchaseFeedbackRow | null {
  return pickRepresentativeTxRow(rows, agentCaip, (r) => deliveryOutcome(r).outcome === "delivered");
}

export type Erc8004ProofOfPayment = {
  chain: string;
  txHash: string;
  fromAddress: string;
  toAddress: string;
  amount: string;
  currency: string;
};

export type Erc8004FeedbackDelivery = {
  /** result_unseen は ERC8004_RESULT_UNSEEN_FROM_WEEK 以降の行だけに付く。 */
  outcome: "delivered" | "not_delivered" | "inconclusive" | "result_unseen";
  l1_status: string;
  http_status: number | null;
  l2_reading: string | null;
  latency_ms: number | null;
  observed_at: string;
  data_returned: boolean | null;
  /** vet402 側の不備の可能性がある 4xx。売り手の失点に数えない。 */
  inconclusive_held: boolean;
  held_reason: string | null;
};

export type Erc8004FeedbackDocument = {
  version: typeof ERC8004_FEEDBACK_SCHEMA;
  issued_at: string;
  receipt_id: string;
  agentCaip: string;
  matchKind: "owner" | "agent_wallet";
  endpoint: string;
  proofOfPayment: Erc8004ProofOfPayment | null;
  delivery: Erc8004FeedbackDelivery;
  vet402: {
    purchase_id: string;
    resource_key: string;
    host: string;
    methodology: string;
  };
  agentRegistry: string;
  contentSha256: string;
};

export type PurchaseFeedbackRow = {
  id: string;
  attempted_at: Date | string;
  resource_key: string;
  network: string | null;
  status: string;
  amount_units: string | null;
  spent_units: string | null;
  tx_hash: string | null;
  http_status_paid: number | null;
  latency_ms: number | null;
  l2_schema: string | null;
  l2_detail: unknown;
  l2_body_head: string | null;
  l2_content_type: string | null;
  pay_to: string | null;
  payer: string | null;
  payload_non_empty: boolean | null;
  /**
   * 2026-12-08.2: 202 の後に結果の URL を取りに行って届いた行（asyncResultDeliveredPredicate）。古い行・試験の行には無い。
   * 使うのは ERC8004_RESULT_UNSEEN_FROM_WEEK の初め以降の行だけ（それより前の週の JSON とハッシュを変えない）。
   */
  async_result_delivered?: boolean | null;
  erc8004_agent: string | null;
  erc8004_match_kind: string | null;
};

export function chainIdForNetwork(network: string | null): string {
  if (!network) return "eip155:8453";
  if (network.startsWith("eip155:")) return network;
  if (network === "base") return "eip155:8453";
  return network;
}

function resultUnseenFromMs(): number {
  const b = isoWeekUtcBounds(ERC8004_RESULT_UNSEEN_FROM_WEEK);
  if (!b) throw new Error("erc8004: ERC8004_RESULT_UNSEEN_FROM_WEEK must be YYYY-Www");
  return b.start.getTime();
}

/**
 * settled で、支払い付きの要求の答えが 202 Accepted か HTTP なし（delivery.ts isUnwatchedPaidAnswer・settledResultUnseenPredicate
 * と同じ形）で、試行が ERC8004_RESULT_UNSEEN_FROM_WEEK の初め以降の行。届いた行・保留の行かは呼び手が先に見る。
 * 202 の結果を後で取りに行って届いた行（async_result_delivered）は届いた行で、ここには来ない（erc8004AsyncDelivered）。
 */
export function isErc8004ResultUnseen(row: Pick<PurchaseFeedbackRow, "status" | "http_status_paid" | "attempted_at">): boolean {
  if (row.status !== "settled" || !isUnwatchedPaidAnswer(row.http_status_paid)) return false;
  const t = row.attempted_at instanceof Date ? row.attempted_at.getTime() : new Date(row.attempted_at).getTime();
  return Number.isFinite(t) && t >= resultUnseenFromMs();
}

/** 202 の後に取りに行って届いた行を届いたに数えるか。ERC8004_RESULT_UNSEEN_FROM_WEEK の初め以降の行だけ（過去の週は変えない）。 */
export function erc8004AsyncDelivered(row: Pick<PurchaseFeedbackRow, "async_result_delivered" | "attempted_at">): boolean {
  if (row.async_result_delivered !== true) return false;
  const t = row.attempted_at instanceof Date ? row.attempted_at.getTime() : new Date(row.attempted_at).getTime();
  return Number.isFinite(t) && t >= resultUnseenFromMs();
}

export function deliveryOutcome(row: PurchaseFeedbackRow): Erc8004FeedbackDelivery {
  const held = heldReasonOf({
    status: row.status,
    httpStatusPaid: row.http_status_paid,
    txHash: row.tx_hash,
    attemptedAt: row.attempted_at,
    network: row.network,
  });
  const delivered = isDelivered({
    status: row.status,
    httpStatusPaid: row.http_status_paid,
    payloadNonEmpty: row.payload_non_empty,
    asyncResultDelivered: erc8004AsyncDelivered(row),
  });
  const l2Reading =
    row.l2_schema === null || row.l2_schema === undefined
      ? null
      : l2ReadingOf(
          {
            l2Schema: row.l2_schema,
            l2Detail: row.l2_detail,
            bodyHead: row.l2_body_head,
            contentType: row.l2_content_type,
          },
          null,
        );

  const attemptedAt =
    row.attempted_at instanceof Date ? row.attempted_at.toISOString() : new Date(row.attempted_at).toISOString();

  let outcome: Erc8004FeedbackDelivery["outcome"];
  if (held) outcome = "inconclusive";
  else if (delivered) outcome = "delivered";
  else if (isErc8004ResultUnseen(row)) outcome = "result_unseen";
  else outcome = "not_delivered";

  return {
    outcome,
    l1_status: row.status,
    http_status: row.http_status_paid,
    l2_reading: l2Reading,
    latency_ms: row.latency_ms,
    observed_at: attemptedAt,
    data_returned: row.payload_non_empty,
    inconclusive_held: held !== null,
    held_reason: held,
  };
}

export function buildProofOfPayment(row: PurchaseFeedbackRow): Erc8004ProofOfPayment | null {
  if (!row.tx_hash || !row.pay_to || !row.payer) return null;
  return {
    chain: chainIdForNetwork(row.network),
    txHash: row.tx_hash.toLowerCase(),
    fromAddress: row.payer.toLowerCase(),
    toAddress: row.pay_to.toLowerCase(),
    amount: row.spent_units ?? row.amount_units ?? "0",
    currency: "USDC",
  };
}

/** 本文 JSON（contentSha256 なし）を安定化して文字列化する。 */
export function serializeFeedbackBody(doc: Omit<Erc8004FeedbackDocument, "contentSha256">): string {
  return JSON.stringify(doc);
}

export function sha256HexUtf8(body: string): string {
  return createHash("sha256").update(body, "utf8").digest("hex");
}

export function buildErc8004FeedbackDocument(row: PurchaseFeedbackRow, issuedAt: string): Erc8004FeedbackDocument | null {
  const agent = parseErc8004AgentCaip(row.erc8004_agent);
  if (!agent || row.erc8004_match_kind !== "owner" && row.erc8004_match_kind !== "agent_wallet") return null;

  const host = sellerHostOfResourceKey(row.resource_key);
  const withoutHash: Omit<Erc8004FeedbackDocument, "contentSha256"> = {
    version: ERC8004_FEEDBACK_SCHEMA,
    issued_at: issuedAt,
    receipt_id: `vet402-${row.id}`,
    agentCaip: row.erc8004_agent!,
    matchKind: row.erc8004_match_kind,
    endpoint: row.resource_key,
    proofOfPayment: buildProofOfPayment(row),
    delivery: deliveryOutcome(row),
    vet402: {
      purchase_id: row.id,
      resource_key: row.resource_key,
      host,
      methodology: "https://vet402.com/observatory/methodology",
    },
    agentRegistry: `eip155:8453:${ERC8004_ADDRESSES.identityRegistry.toLowerCase()}`,
  };
  const body = serializeFeedbackBody(withoutHash);
  return { ...withoutHash, contentSha256: sha256HexUtf8(body) };
}

/** ISO 週 YYYY-Www の UTC 境界 [start, end)。 */
export function isoWeekUtcBounds(week: string): { start: Date; end: Date } | null {
  const m = /^(\d{4})-W(\d{2})$/.exec(week.trim());
  if (!m) return null;
  const year = Number(m[1]);
  const w = Number(m[2]);
  if (w < 1 || w > 53) return null;
  // ISO week: Monday 00:00 UTC of week 1 contains Jan 4.
  const jan4 = new Date(Date.UTC(year, 0, 4));
  const day = jan4.getUTCDay() || 7;
  const mondayWeek1 = new Date(Date.UTC(year, 0, 4 - day + 1));
  const start = new Date(mondayWeek1.getTime() + (w - 1) * 7 * 86_400_000);
  const end = new Date(start.getTime() + 7 * 86_400_000);
  return { start, end };
}

export function parseAgentIdParam(raw: string): { chainId: number; agentId: bigint; caip: string } | null {
  const trimmed = raw.trim();
  const caip = parseErc8004AgentCaip(trimmed.startsWith("eip155:") ? trimmed : `eip155:8453:${trimmed}`);
  if (!caip) return null;
  const chainNum = Number(caip.chain.replace("eip155:", ""));
  if (!Number.isFinite(chainNum)) return null;
  try {
    return { chainId: chainNum, agentId: BigInt(caip.agentId), caip: `eip155:${chainNum}:${caip.agentId}` };
  } catch {
    return null;
  }
}

export type Erc8004WeeklySummary = {
  schema: typeof ERC8004_FEEDBACK_SCHEMA;
  agentCaip: string;
  week: string;
  period: { from: string; to: string };
  methodology: string;
  /** resultUnseen は ERC8004_RESULT_UNSEEN_FROM_WEEK 以降の週だけに出る（それより前の週の JSON は変えない）。 */
  population: { purchases: number; delivered: number; resultUnseen?: number; deliveredRate: number | null };
  transactions: {
    purchase_id: string;
    tx_hash: string | null;
    attempted_at: string;
    delivered: boolean;
    network?: string;
  }[];
  proofOfPayment?: Erc8004ProofOfPayment;
  contentSha256: string;
};

export function buildWeeklySummary(input: {
  agentCaip: string;
  week: string;
  period: { from: string; to: string };
  rows: PurchaseFeedbackRow[];
  issuedAt: string;
}): Erc8004WeeklySummary {
  const deliveredCount = input.rows.filter((r) => deliveryOutcome(r).outcome === "delivered").length;
  const purchases = input.rows.length;
  const unseenWeek = isoWeekAtOrAfter(input.week, ERC8004_RESULT_UNSEEN_FROM_WEEK);
  const resultUnseen = unseenWeek ? input.rows.filter((r) => deliveryOutcome(r).outcome === "result_unseen").length : 0;
  const rateDenominator = purchases - resultUnseen;
  const withoutHash: Omit<Erc8004WeeklySummary, "contentSha256"> = {
    schema: ERC8004_FEEDBACK_SCHEMA,
    agentCaip: input.agentCaip,
    week: input.week,
    period: input.period,
    methodology: "https://vet402.com/observatory/methodology#erc8004",
    population: unseenWeek
      ? {
          purchases,
          delivered: deliveredCount,
          resultUnseen,
          deliveredRate: rateDenominator > 0 ? Math.round((deliveredCount / rateDenominator) * 10_000) / 100 : null,
        }
      : {
          purchases,
          delivered: deliveredCount,
          deliveredRate: purchases > 0 ? Math.round((deliveredCount / purchases) * 10_000) / 100 : null,
        },
    transactions: input.rows.map((r) => {
      const base = {
        purchase_id: r.id,
        tx_hash: r.tx_hash,
        attempted_at:
          r.attempted_at instanceof Date ? r.attempted_at.toISOString() : new Date(r.attempted_at).toISOString(),
        delivered: deliveryOutcome(r).outcome === "delivered",
      };
      if (isoWeekAtOrAfter(input.week, ERC8004_WEEKLY_PROOF_OF_PAYMENT_FROM_WEEK)) {
        return { ...base, network: chainIdForNetwork(r.network) };
      }
      return base;
    }),
  };
  if (isoWeekAtOrAfter(input.week, ERC8004_WEEKLY_PROOF_OF_PAYMENT_FROM_WEEK)) {
    const rep = representativeWeeklyProofRow(input.rows, input.agentCaip);
    const pop = rep ? buildProofOfPayment(rep) : null;
    if (pop) withoutHash.proofOfPayment = pop;
  }
  const body = JSON.stringify(withoutHash);
  return { ...withoutHash, contentSha256: sha256HexUtf8(body) };
}