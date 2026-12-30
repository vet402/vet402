// 覚えやすい URL を断る時の 1 行（400）と、案内の面が使う見本。proxy が読むので、答えの組み立てを引き込まない（topics.ts は語の表だけで、ほかを読まない）。
import { KNOWN_JOBS } from "@/lib/find/topics";
import { SITE_URL } from "@/lib/site-url";
import type { ShortUrlRefusal } from "./parse";

export const SHORT_FIND_FORM = `${SITE_URL}/find/<job>`;
export const SHORT_FIND_EXAMPLE = `${SITE_URL}/find/weather`;
export const SHORT_TX_FORM = `${SITE_URL}/tx/<network>/<transaction hash>`;
export const SHORT_TX_EXAMPLE = `${SITE_URL}/tx/base/0xTRANSACTION_HASH`;

const TX_WAIT = "Do not pay again on this answer.";
const REFUSAL_TEXT: Record<ShortUrlRefusal, string> = {
  find_list: `Jobs vet402 knows: ${KNOWN_JOBS.join(", ")}. Open ${SHORT_FIND_FORM} for its sellers, for example ${SHORT_FIND_EXAMPLE}. This page lists jobs and searched for none.`,
  find_words: `NOT SEARCHED. Put the job in 3 to 80 characters after ${SITE_URL}/find/ and open it, for example ${SHORT_FIND_EXAMPLE} or ${SITE_URL}/find/stock-price. Jobs vet402 knows: ${KNOWN_JOBS.join(", ")}`,
  find_url: `NOT SEARCHED. ${SITE_URL}/find/ takes a job in plain words, for example ${SHORT_FIND_EXAMPLE}. To look at one seller URL, open ${SITE_URL}/ with that URL at the end.`,
  tx_form: `NOT READ. ${TX_WAIT} Open ${SHORT_TX_FORM} with the whole transaction hash, for example ${SHORT_TX_EXAMPLE}`,
  tx_network: `NOT READ. ${TX_WAIT} vet402 does not know that network name. Use a name such as base, solana, tempo, celo, arc, bnb, arbitrum, avalanche, xrpl or stellar, or a CAIP-2 id such as eip155:8453, in ${SHORT_TX_FORM}`,
};

export const shortUrlRefusalStatus = (reason: ShortUrlRefusal): 200 | 400 => (reason === "find_list" ? 200 : 400);

export function shortUrlRefusalText(reason: ShortUrlRefusal): string {
  return `${REFUSAL_TEXT[reason]}\n`;
}
