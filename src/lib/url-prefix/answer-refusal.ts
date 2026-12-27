// 案2: 断る時の 1 行（400）。proxy が読むので、判定の組み立て（answer.ts）を引き込まないよう分けてある。
import { SITE_URL } from "@/lib/site-url";
import type { UrlPrefixRefusal } from "./parse";

export const URL_PREFIX_EXAMPLE = `${SITE_URL}/https://api.exa.ai/search`;

const REFUSAL_TEXT: Record<UrlPrefixRefusal, string> = {
  http: `vet402 checks https URLs. Change http:// to https:// and open it again, for example ${URL_PREFIX_EXAMPLE}`,
  own_url: `That is an address on vet402.com. Put the seller's own URL after ${SITE_URL}/ once, for example ${URL_PREFIX_EXAMPLE}`,
  invalid: `Put one full https URL after ${SITE_URL}/, for example ${URL_PREFIX_EXAMPLE}`,
};

export function urlPrefixRefusalText(reason: UrlPrefixRefusal): string {
  return `${REFUSAL_TEXT[reason]}\n`;
}

export const URL_PREFIX_DROPPED_NOTE =
  "The query string, fragment or login in that URL was dropped. This answer is for the address without it.";
