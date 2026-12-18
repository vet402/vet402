// ============================================================
// host の証明。サーバが発行したトークンを、その host の固定パスへ置く。
// 入口: issueSellerPlanChallenge / confirmSellerPlanChallenge。呼び手: seller-plan-core。
// 注意: トークンは推測できない 32 バイト。本文の完全一致だけを受け、リダイレクトは受けない。
// ============================================================
import { createHash, randomBytes } from "node:crypto";

import { safeFetch } from "@/lib/net/safe-fetch";

import { SELLER_PLAN_CHALLENGE_TTL_MS, sellerPlanWellKnownUrl } from "./seller-plan-terms";
import type { SellerPlanStore } from "./seller-plan-store";

export function sellerPlanTokenHash(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export function newSellerPlanToken(): string {
  return randomBytes(32).toString("hex");
}

/** 応答本文がトークン 64 文字ちょうどでなければ null。それより長い本文は読み切らない。 */
export async function readExactSellerPlanToken(res: Response): Promise<string | null> {
  if (!res.body) return null;
  const reader = res.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > 64) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    parts.push(value);
  }
  if (size !== 64) return null;
  const text = Buffer.concat(parts.map((part) => Buffer.from(part))).toString("utf8");
  return /^[0-9a-f]{64}$/.test(text) ? text : null;
}

export async function fetchSellerPlanProofBody(
  host: string,
  fetchImpl: (url: string, init?: RequestInit) => Promise<Response>,
): Promise<string | null> {
  let res: Response;
  try {
    res = await fetchImpl(sellerPlanWellKnownUrl(host), { method: "GET", redirect: "manual" });
  } catch {
    return null;
  }
  if (res.status !== 200) return null;
  try {
    return await readExactSellerPlanToken(res);
  } catch {
    return null;
  }
}

export function sellerPlanSafeFetch(url: string, init?: RequestInit): Promise<Response> {
  return safeFetch(url, { ...init, redirect: "manual" }, { httpsOnly: true, maxRedirects: 0 });
}

export async function issueSellerPlanChallenge(
  store: SellerPlanStore,
  host: string,
  nowMs: number,
): Promise<{ token: string; expiresAt: string; wellKnownUrl: string }> {
  const token = newSellerPlanToken();
  const expiresAt = new Date(nowMs + SELLER_PLAN_CHALLENGE_TTL_MS).toISOString();
  await store.issueChallenge(host, sellerPlanTokenHash(token), expiresAt, new Date(nowMs).toISOString());
  return { token, expiresAt, wellKnownUrl: sellerPlanWellKnownUrl(host) };
}

export async function confirmSellerPlanChallenge(
  store: SellerPlanStore,
  host: string,
  nowMs: number,
  fetchImpl: (url: string, init?: RequestInit) => Promise<Response>,
): Promise<boolean> {
  const token = await fetchSellerPlanProofBody(host, fetchImpl);
  if (!token) return false;
  return store.consumeChallenge(host, sellerPlanTokenHash(token), new Date(nowMs).toISOString());
}
