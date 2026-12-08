// ============================================================
// POST /api/v1/safepay/reports の本体（SAFE_PAY B4・2026-12-06）。
//
// 買い手（safePay の呼び手）が任意で送る受領証を受ける。数えるのは次を全部満たす報告だけ:
//   1. 受領証が SDK の形（ドメイン・型・長さ）に合う
//   2. EIP-712 の署名が message.payer から出ている（EOA は ecrecover、Base のスマートアカウントは ERC-1271）
//   3. payer が vet402 自身の財布ではない
//   4. txHash がチェーンで確かめられ、payer から payTo へ amount が動いている
//   5. 同じ (network, txHash) をまだ数えていない（一意索引で 1 回だけ）
// 回数の制限は route が IP ごとに掛ける。
//
// 表（safepay_reports）がまだ無い間は、署名もチェーンも読まずに 503 not_accepting_yet を返して何も残さない。
// 本文も payer も保存しない。売り手頁が読むのは host ごとの数だけ（read.ts）。
// resource_url は origin + path だけを保存する（クエリ・#・userinfo は落とす。2026-12-08 privacy D6）。買い手の
// クエリには検索語や買い手側の識別子が入り得るし、売り手頁が要るのは host だけ。署名の確かめは受け取った原文で済ませる。
// ============================================================
import { sql } from "drizzle-orm";
import { isMissingSchemaError } from "@/lib/db/pg-errors";
import { rowsOf } from "@/lib/settlements/upsert";
import { parseSafePayReceipt, SAFE_PAY_RECEIPT_TYPES, type SafePayReceiptIn } from "./receipt-shape";

type Exec = { execute: (q: ReturnType<typeof sql>) => Promise<unknown> };

export type ChainRead =
  | { state: "confirmed" | "failed" | "not_found"; block: string | null; from: string | null; to: string | null; asset: string | null; amount: string | null }
  | { state: "unsupported" | "unavailable" };

export type SafePayReportDeps = {
  db: Exec | null;
  /** Reads the transaction on its chain. `payer` picks the transfer leg from that address. */
  readChain: (network: string, tx: string, payer: string) => Promise<ChainRead>;
  /** True when the address is one of vet402's own wallets. */
  isOwnPayer: (payer: string) => Promise<boolean>;
  /** True when the EIP-712 signature is message.payer's own (an EOA signature). */
  eoaSignatureValid: (receipt: SafePayReceiptIn) => Promise<boolean>;
  /** ERC-1271 check for a contract wallet. Null when it cannot be checked on that network. */
  erc1271Valid?: (receipt: SafePayReceiptIn) => Promise<boolean | null>;
};

export type SafePayReportReason =
  | "invalid_receipt"
  | "not_accepting_yet"
  | "unsigned"
  | "signature_invalid"
  | "vet402_wallet"
  | "no_transaction"
  | "unsupported_network"
  | "chain_unavailable"
  | "tx_not_confirmed"
  | "chain_mismatch"
  | "duplicate_tx";

export type SafePayReportOutcome = {
  status: 200 | 400 | 422 | 503;
  body: { counted: boolean; reason: SafePayReportReason | null; delivered?: boolean; host?: string };
};

const REASON_STATUS: Record<SafePayReportReason, 400 | 422 | 503 | 200> = {
  invalid_receipt: 400,
  not_accepting_yet: 503,
  unsigned: 422,
  signature_invalid: 422,
  vet402_wallet: 422,
  no_transaction: 422,
  unsupported_network: 422,
  chain_unavailable: 503,
  tx_not_confirmed: 422,
  chain_mismatch: 422,
  duplicate_tx: 200,
};

function refuse(reason: SafePayReportReason): SafePayReportOutcome {
  return { status: REASON_STATUS[reason], body: { counted: false, reason } };
}

/** Whether the report table exists. A missing table is "not accepting yet", not an outage. */
export async function safepayReportsTableReady(db: Exec | null): Promise<boolean> {
  if (!db) return false;
  try {
    await db.execute(sql`SELECT 1 FROM safepay_reports LIMIT 0`);
    return true;
  } catch (error) {
    if (isMissingSchemaError(error)) return false;
    throw error;
  }
}

function sameAddress(a: string | null, b: string | null): boolean {
  if (a === null || b === null) return false;
  return a.startsWith("0x") ? a.toLowerCase() === b.toLowerCase() : a === b;
}

function sameUnits(a: string | null, b: string): boolean {
  if (a === null || !/^[0-9]+$/.test(a) || !/^[0-9]+$/.test(b)) return false;
  return BigInt(a) === BigInt(b);
}

/** EVM hashes are case-insensitive, so one transaction has one key. Other chains keep their case. */
function txKey(tx: string): string {
  const t = tx.trim();
  return t.startsWith("0x") ? t.toLowerCase() : t;
}

/** The URL kept in safepay_reports.resource_url: origin + path, without query, fragment or userinfo. */
export function storedResourceUrl(resource: string): string {
  const u = new URL(resource);
  return `${u.origin}${u.pathname}`;
}

async function receiptSha256(r: SafePayReceiptIn): Promise<string> {
  const ordered = Object.fromEntries(SAFE_PAY_RECEIPT_TYPES.SafePayReceipt.map(({ name }) => [name, r.message[name as keyof typeof r.message]]));
  const bytes = new TextEncoder().encode(JSON.stringify({ message: ordered, signature: r.signature }));
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function processSafePayReport(raw: unknown, deps: SafePayReportDeps): Promise<SafePayReportOutcome> {
  const input = raw && typeof raw === "object" && !Array.isArray(raw) && "receipt" in raw ? (raw as { receipt: unknown }).receipt : raw;
  const receipt = parseSafePayReceipt(input);
  if (!receipt) return refuse("invalid_receipt");
  let host: string;
  try {
    const u = new URL(receipt.message.resource);
    if (u.protocol !== "https:") return refuse("invalid_receipt");
    host = u.hostname.toLowerCase();
  } catch {
    return refuse("invalid_receipt");
  }

  // Before any signature or chain work: no table, nothing kept.
  if (!(await safepayReportsTableReady(deps.db))) return refuse("not_accepting_yet");

  if (receipt.signature === null) return refuse("unsigned");
  const m = receipt.message;
  let method: "ecdsa" | "erc1271" | null = null;
  if (await deps.eoaSignatureValid(receipt)) method = "ecdsa";
  else if (deps.erc1271Valid && (await deps.erc1271Valid(receipt)) === true) method = "erc1271";
  if (method === null) return refuse("signature_invalid");

  if (await deps.isOwnPayer(m.payer)) return refuse("vet402_wallet");
  if (m.txHash.trim() === "") return refuse("no_transaction");

  const chain = await deps.readChain(m.network, m.txHash.trim(), m.payer);
  if (chain.state === "unsupported") return refuse("unsupported_network");
  if (chain.state === "unavailable") return refuse("chain_unavailable");
  if (chain.state !== "confirmed") return refuse("tx_not_confirmed");
  if (!sameAddress(chain.from, m.payer) || !sameAddress(chain.to, m.payTo) || !sameUnits(chain.amount, m.amount)) {
    return refuse("chain_mismatch");
  }
  if (chain.asset !== null && m.asset !== "" && !sameAddress(chain.asset, m.asset)) return refuse("chain_mismatch");

  const inserted = rowsOf<{ id: unknown }>(
    await deps.db!.execute(sql`
      INSERT INTO safepay_reports
        (network, tx_hash, host, resource_url, pay_to, amount, delivered, response_status, receipt_sha256, verify_method, chain_block)
      VALUES
        (${m.network}, ${txKey(m.txHash)}, ${host}, ${storedResourceUrl(m.resource)}, ${m.payTo}, ${m.amount}, ${m.delivered},
         ${m.responseStatus}, ${await receiptSha256(receipt)}, ${method}, ${chain.block})
      ON CONFLICT (network, tx_hash) DO NOTHING
      RETURNING id
    `),
  );
  if (inserted.length === 0) return { status: 200, body: { counted: false, reason: "duplicate_tx", host } };
  return { status: 200, body: { counted: true, reason: null, delivered: m.delivered, host } };
}
