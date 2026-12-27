// 案2: 断る時の 1 行（400）。proxy が読むので、判定の組み立て（answer.ts）を引き込まないよう分けてある。
import { SITE_URL } from "@/lib/site-url";
import type { UrlPrefixRefusal } from "./parse";

export const URL_PREFIX_EXAMPLE = `${SITE_URL}/https://api.exa.ai/search`;

const REFUSAL_TEXT: Record<UrlPrefixRefusal, string> = {
  http: `vet402 checks https URLs. Change http:// to https:// and open it again, for example ${URL_PREFIX_EXAMPLE}`,
  own_url: `That is an address on vet402.com. Put the seller's own URL after ${SITE_URL}/ once, for example ${URL_PREFIX_EXAMPLE}`,
  invalid: `Put one full https URL after ${SITE_URL}/ and open it. A host with xn-- or a character outside a-z, 0-9, dot and hyphen goes to the end of ${SITE_URL}/api/v1/check?url= instead. Example: ${URL_PREFIX_EXAMPLE}`,
};

export function urlPrefixRefusalText(reason: UrlPrefixRefusal): string {
  return `${REFUSAL_TEXT[reason]}\n`;
}

export const URL_PREFIX_DROPPED_NOTE =
  "The query string, fragment or login in that URL was dropped. This answer is for the address without it.";

/** 捨てた時の、完全な URL の確かめ方。送る前に外す物を先に言う（URL は相手のログにも vet402 のログにも残る）。 */
export const URL_PREFIX_FULL_URL_NEXT = `To check the full URL, first take out any key, login or personal text. Then URL-encode it, add it to the end of ${SITE_URL}/api/v1/check?url= and open that.`;

/** 捨てた後の住所に記録が無い時。完全な URL は調べていないので「まだ払っていない」とは言えない（クエリつきは別の出品）。 */
export const URL_PREFIX_NO_RECORD_DROPPED =
  "vet402 has no record for the address without the part that was dropped. It did not look up the full URL.";
