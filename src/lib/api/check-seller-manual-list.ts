// ============================================================
// 共有 check キャッシュの「後」に、呼び手ごとに名簿を1回だけ当てる。
// ============================================================
import type { CheckSellerOutput } from "@/lib/mcp/schemas";
import type { CheckSellerDeps } from "@/lib/mcp/check-seller-deps";
import type { CheckSellerCacheTiming } from "@/lib/api/check-seller-miss-timing";
import { ManualListLookupSession } from "@/lib/decision/manual-list-enforce";
import { SITE } from "@/lib/mcp/text";

const RECORD_PATH = `${SITE}/observatory/e/`;

export function observatoryIdFromRecordUrl(recordUrl: string | null): string | null {
  if (!recordUrl || !recordUrl.startsWith(RECORD_PATH)) return null;
  const id = recordUrl.slice(RECORD_PATH.length);
  return id.length > 0 ? id : null;
}

function blockOutputWithoutDecide(out: CheckSellerOutput): CheckSellerOutput {
  const reason_codes = [
    "operator_blacklist",
    ...out.reason_codes.filter((code) => code !== "operator_blacklist"),
  ];
  return { ...out, recommendation: "BLOCK", reason_codes };
}

/** 中立な check 本文に、呼び手の名簿を当てる（共有キャッシュの外）。 */
export async function applyManualListToCheckSellerOutput(
  deps: CheckSellerDeps,
  input: { url: string; method?: string; observatoryId?: string; network?: string },
  out: CheckSellerOutput,
  listWallets: readonly string[],
  timing?: CheckSellerCacheTiming,
): Promise<CheckSellerOutput> {
  const extra = deps.extraManualListWallets ?? [];
  const session = deps.manualListSession ?? new ManualListLookupSession();

  if (out.recommendation === null || out.not_in_catalog) {
    if (extra.length === 0) return out;
    if (!(await session.isSellerBlacklisted(deps.apiKeyId, extra))) return out;
    return blockOutputWithoutDecide(out);
  }

  const wallets = [...listWallets, ...extra];
  if (wallets.length === 0) return out;
  if (!(await session.isSellerBlacklisted(deps.apiKeyId, wallets))) return out;

  const { checkSellerBundle } = await import("@/lib/mcp/tools");
  const blocked = await checkSellerBundle(
    { ...deps, checkSellerOperatorBlacklist: true },
    input,
    timing,
  );
  return blocked.seller;
}