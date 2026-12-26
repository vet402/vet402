import { readBodyCapped } from "../net/read-capped";
import { canaryApiHeaders } from "../surface-canary/api-auth";

export const CLAIMS_BASE = "https://vet402.com";
// 冷えた時の /accuracy の実測が 35 秒（2026-12-26）。
const TIMEOUT_MS = 60_000;
/** 主張が読む答えは数 KB〜数百 KB。これを超えたら読めなかった扱い。 */
const MAX_BYTES = 8 * 1024 * 1024;

/**
 * 主張の照合先を1つ読む。監視の鍵は canaryApiHeaders が https://vet402.com/api/v1/ にだけ付ける。
 * 転送は追わない: 許可した先の外へ鍵が進まないように。転送を返す URL は「読めなかった」になる。
 */
export async function fetchClaimJson(url: string, key: string | undefined): Promise<unknown> {
  const res = await fetch(url, {
    method: "GET",
    redirect: "error",
    headers: {
      accept: "application/json",
      "user-agent": "vet402-claims-canary",
      ...canaryApiHeaders(url, CLAIMS_BASE, key),
    },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`);
  const text = await readBodyCapped(res, MAX_BYTES);
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`not JSON (${res.headers.get("content-type") ?? "no content-type"}, ${text.length} bytes)`);
  }
}
