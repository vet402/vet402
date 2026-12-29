// POST /api/v1/check/presign の accepts[].reason_codes の一覧（1 か所）。docs の頁が読むので、サーバーの部品を import しない。
import type { TermsMismatchReason } from "../../../packages/sdk/src/terms-match";

/**
 * accepts[].reason_codes の全部の語と、その offer をどうするか。openapi と docs の一覧もこの表（試験が照合する）。
 * stop: その offer は払わない。ask: 利用者が決めるまで払わない。
 */
export const PRESIGN_CODES: Readonly<Record<TermsMismatchReason | "resource_uncatalogued", { do: "stop" | "ask"; means: string }>> = {
  payee_mismatch: { do: "stop", means: "payTo is not the recipient on record. Letter case counts on Solana and not in a 0x address." },
  price_above_declared: { do: "stop", means: "the amount is above the one vet402 paid." },
  chain_or_asset_mismatch: { do: "stop", means: "the scheme or asset is not the one vet402 paid with." },
  payee_unverified_on_rail: { do: "ask", means: "vet402 has no delivery to this payTo on this chain (rail means chain)." },
  price_unverified: { do: "ask", means: "vet402 could not compare the amount, or the asset is not the one on record." },
  evidence_unavailable: { do: "ask", means: "the offer could not be read and shows no other difference, or the record has no terms to compare it with." },
  resource_uncatalogued: { do: "ask", means: "vet402 has no listing for this URL, so terms_match is null." },
};

/** 表を 1 行ずつの文にした物。 */
export const PRESIGN_CODES_TEXT = `stop means do not pay that offer. ask means do not pay it until your user decides. ${Object.entries(PRESIGN_CODES)
  .map(([code, v]) => `${code} (${v.do}): ${v.means}`)
  .join(" ")}`;
