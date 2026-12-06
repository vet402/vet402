import { NextRequest, NextResponse } from "next/server";
import { sql } from "drizzle-orm";
import { getClientIp } from "@/lib/api/client-ip";
import { consumeIpRateLimit, ipRateLimitHeaders } from "@/lib/api/ip-rate-limit";
import { exportDisallowedMethodHandlers } from "@/lib/api/method-not-allowed";
import { getDb } from "@/lib/db/client";
import { getPublicClient } from "@/lib/chain/client";
import { classifyPaymentNetwork, readPaymentOnChain } from "@/lib/payment-proof/chain";
import { VET402_STATIC_OWN_PAYER_ADDRESSES_BASE } from "@/lib/kpi/own-payers";
import { rowsOf } from "@/lib/settlements/upsert";
import { processSafePayReport, type ChainRead, type SafePayReportDeps } from "@/lib/safepay-reports/intake";
import {
  ERC1271_MAGIC_VALUE,
  SAFE_PAY_RECEIPT_DOMAIN,
  SAFE_PAY_RECEIPT_PRIMARY_TYPE,
  SAFE_PAY_RECEIPT_TYPES,
  type SafePayReceiptIn,
} from "@/lib/safepay-reports/receipt-shape";
import { logServerErrorSafe } from "@/lib/util/log-safe";

/**
 * POST /api/v1/safepay/reports (SAFE_PAY B4, 2026-12-06)
 * A buyer sends the EIP-712 receipt safePay signed with its own wallet. It is counted when the signature
 * checks and the transaction is found on chain, once per transaction. Until scripts/sql/2026-12-06-safepay-reports.sql
 * is applied, it answers 503 not_accepting_yet and keeps nothing.
 */

const RL_LIMIT = 10;
const RL_WINDOW_MS = 60_000;
const BODY_MAX_BYTES = 32_768;
const CHAIN_TIMEOUT_MS = 8_000;
const BASE_CAIP2 = "eip155:8453";

export const dynamic = "force-dynamic";

function typedOf(r: SafePayReceiptIn) {
  return {
    domain: { ...SAFE_PAY_RECEIPT_DOMAIN },
    types: SAFE_PAY_RECEIPT_TYPES,
    primaryType: SAFE_PAY_RECEIPT_PRIMARY_TYPE,
    message: {
      ...r.message,
      payer: r.message.payer as `0x${string}`,
      challengeSha256: r.message.challengeSha256 as `0x${string}`,
      bodySha256: r.message.bodySha256 as `0x${string}`,
      responseStatus: BigInt(r.message.responseStatus),
      issuedAt: BigInt(r.message.issuedAt),
    },
  } as const;
}

function withTimeout<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([p, new Promise<T>((resolve) => { timer = setTimeout(() => resolve(fallback), ms); })]).finally(() => clearTimeout(timer));
}

function defaultDeps(): SafePayReportDeps {
  const db = getDb();
  return {
    db,
    eoaSignatureValid: async (r) => {
      try {
        const { verifyTypedData } = await import("viem");
        return await verifyTypedData({ ...typedOf(r), address: r.message.payer as `0x${string}`, signature: r.signature as `0x${string}` });
      } catch {
        return false;
      }
    },
    erc1271Valid: async (r) => {
      if (r.message.network !== BASE_CAIP2) return null;
      try {
        const { hashTypedData } = await import("viem");
        const magic = await getPublicClient().readContract({
          address: r.message.payer as `0x${string}`,
          abi: [{ type: "function", name: "isValidSignature", stateMutability: "view", inputs: [{ name: "hash", type: "bytes32" }, { name: "signature", type: "bytes" }], outputs: [{ name: "magicValue", type: "bytes4" }] }] as const,
          functionName: "isValidSignature",
          args: [hashTypedData(typedOf(r)), r.signature as `0x${string}`],
        });
        return typeof magic === "string" && magic.toLowerCase() === ERC1271_MAGIC_VALUE;
      } catch {
        return false;
      }
    },
    isOwnPayer: async (payer) => {
      const p = payer.toLowerCase();
      if (VET402_STATIC_OWN_PAYER_ADDRESSES_BASE.some((a) => a.toLowerCase() === p)) return true;
      if (!db) return false;
      // Any address that has signed a vet402 purchase is a vet402 wallet.
      const rows = rowsOf(
        await db.execute(sql`
          SELECT 1 FROM x402_l1_purchases
          -- blind-allow: own-wallet check for safePay reports, returns one boolean and no row, not a public reader
          WHERE lower(payer) = ${p} LIMIT 1
        `),
      );
      return rows.length > 0;
    },
    readChain: async (network, tx, payer): Promise<ChainRead> => {
      const c = classifyPaymentNetwork(network);
      if (c.kind === "unsupported") return { state: "unsupported" };
      const read = await withTimeout(
        readPaymentOnChain(c.network, tx, payer, undefined).catch(() => ({ state: "unavailable" as const })),
        CHAIN_TIMEOUT_MS,
        { state: "unavailable" as const },
      );
      if (read.state === "unavailable") return { state: "unavailable" };
      return read as ChainRead;
    },
  };
}

export async function POST(request: NextRequest) {
  const ip = getClientIp(request) ?? "unknown";
  const limited = await consumeIpRateLimit(`safepay-reports:${ip}`, RL_LIMIT, RL_WINDOW_MS);
  const headers = ipRateLimitHeaders(limited);
  if (!limited.allowed) return NextResponse.json({ error: "rate_limited" }, { status: 429, headers });
  const declared = Number(request.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > BODY_MAX_BYTES) {
    return NextResponse.json({ counted: false, reason: "invalid_receipt" }, { status: 400, headers });
  }
  let body: unknown;
  try {
    const text = await request.text();
    if (text.length > BODY_MAX_BYTES) return NextResponse.json({ counted: false, reason: "invalid_receipt" }, { status: 400, headers });
    body = JSON.parse(text) as unknown;
  } catch {
    return NextResponse.json({ counted: false, reason: "invalid_receipt" }, { status: 400, headers });
  }
  try {
    const out = await processSafePayReport(body, defaultDeps());
    return NextResponse.json(out.body, { status: out.status, headers });
  } catch (error) {
    logServerErrorSafe("safepay.reports", error);
    return NextResponse.json({ counted: false, reason: "temporarily_unavailable" }, { status: 503, headers });
  }
}

const __disallowed = exportDisallowedMethodHandlers(["POST"]);
export const { GET, HEAD, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
