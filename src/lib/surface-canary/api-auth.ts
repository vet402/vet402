// ============================================================
// 自社の見張りが vet402 の API を鍵付きで呼ぶための 1 か所（2026-12-14）。
//
// 鍵なしの日の無料枠（IP・UTC の日ごと）は keyless-daily/config.ts の 2 つ: /api/v1/check と decision の口で 1 つ、/check のページと
// MCP の道具（check_x402_seller を除く）で 1 つ（presign・resolve は数えない）。surface-consistency-canary は 1 回の実行で
// resources/{id}/decision を 100 回前後呼ぶ。枠が 100 回だった時は鍵なしでは途中で
// 402 になった（2026-12-12 の実行で 51 件目の decision が 402）。User-Agent や Referer は誰でも名乗れるので、それで
// 外すことはしない（usage.ts の keylessDailyAppliesToRequest）。外すのは既存の仕組みの「有効な API キー」だけ。
//
// 鍵は環境変数 VET402_MONITOR_API_KEY（GitHub Actions の secret から渡す）。無ければ今までどおり鍵なしで呼ぶ。
// 鍵を付けるのは vet402 自身の /api/v1/ への要求だけ（売り手や他のホストへは送らない）。
// ============================================================

export const MONITOR_API_KEY_ENV = "VET402_MONITOR_API_KEY";

/** url が base の /api/v1/ の下で、鍵があるときだけ Authorization を返す。それ以外は空。 */
export function canaryApiHeaders(url: string, base: string, key: string | undefined): Record<string, string> {
  const k = (key ?? "").trim();
  if (!k) return {};
  let target: URL;
  let root: URL;
  try {
    target = new URL(url);
    root = new URL(base);
  } catch {
    return {};
  }
  if (target.origin !== root.origin) return {};
  if (!target.pathname.startsWith("/api/v1/")) return {};
  return { authorization: `Bearer ${k}` };
}

export function monitorApiKey(): string | undefined {
  const v = process.env[MONITOR_API_KEY_ENV]?.trim();
  return v ? v : undefined;
}
