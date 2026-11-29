export type Vet402CheckResult = {
  recommendation: string;
  not_in_catalog?: boolean;
  reason_codes?: string[];
  evidence_url?: string;
  receipt?: {
    input_sha256: string;
    verdict: string;
    as_of: string;
    signer: string;
    signature: string;
  };
};

export type Vet402ReceiptVerifyResult = { ok: boolean; error?: string };

export const DEFAULT_CHECK_BASE = "https://vet402.com/api/v1/check";
export const DEFAULT_RECEIPT_VERIFY_URL = "https://vet402.com/api/v1/receipts/verify";

export type FetchFn = typeof fetch;

/** Key-less GET /api/v1/check?url=… (same surface as MPP directory listings on Tempo). */
export async function vet402Check(
  resourceUrl: string,
  fetchFn: FetchFn,
  checkBase = DEFAULT_CHECK_BASE,
): Promise<Vet402CheckResult> {
  const u = new URL(checkBase);
  u.searchParams.set("url", resourceUrl);
  const res = await fetchFn(u);
  if (!res.ok) throw new Error(`vet402 check HTTP ${res.status}`);
  const body: unknown = await res.json();
  if (typeof body !== "object" || body === null || typeof (body as Vet402CheckResult).recommendation !== "string") {
    throw new Error("vet402 check: unexpected body");
  }
  return body as Vet402CheckResult;
}

/** Optional POST /api/v1/receipts/verify when the check body includes receipt. */
export async function vet402VerifyReceipt(
  receipt: NonNullable<Vet402CheckResult["receipt"]>,
  fetchFn: FetchFn,
  verifyUrl = DEFAULT_RECEIPT_VERIFY_URL,
): Promise<Vet402ReceiptVerifyResult> {
  const res = await fetchFn(verifyUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(receipt),
  });
  const body: unknown = await res.json().catch(() => ({}));
  if (res.status !== 200) throw new Error(`receipt verify HTTP ${res.status}`);
  if (typeof body !== "object" || body === null || typeof (body as Vet402ReceiptVerifyResult).ok !== "boolean") {
    throw new Error("receipt verify: unexpected body");
  }
  return body as Vet402ReceiptVerifyResult;
}

export type PayPolicy = {
  /** When true, WARN and not_in_catalog block like BLOCK. Default false (WARN proceeds). */
  blockOnWarn?: boolean;
};

export type PayDecision = { pay: true } | { pay: false; reason: string };

/** Maps vet402 check to pay or stop. Kept pure for tests. */
export function payDecisionFromCheck(body: Vet402CheckResult, policy: PayPolicy = {}): PayDecision {
  if (body.recommendation === "BLOCK") {
    const codes = body.reason_codes?.length ? body.reason_codes.join(",") : "BLOCK";
    return { pay: false, reason: `vet402 BLOCK ${codes}`.trim() };
  }
  const known = body.recommendation === "ALLOW" || body.recommendation === "WARN" || body.not_in_catalog === true;
  if (!known) {
    // An answer this example cannot read is not a reason to pay.
    return { pay: false, reason: `vet402 answer not readable (${String(body.recommendation)})` };
  }
  const warnLike = body.recommendation === "WARN" || body.not_in_catalog === true;
  if (policy.blockOnWarn && warnLike) {
    return { pay: false, reason: "vet402 WARN or not_in_catalog (block_on_warn)" };
  }
  return { pay: true };
}