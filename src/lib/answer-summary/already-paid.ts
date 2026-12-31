// もう払った人への 1 行。check・decision の答えと、先頭 URL の文字の答え（src/lib/url-prefix/answer.ts）が同じ文を読む。
import { SITE_URL } from "@/lib/site-url";

export const AFTER_PAY_POST_URL = `${SITE_URL}/api/v1/after-pay`;
export const NO_HASH_AFTER_PAY_DOCS = `${SITE_URL}/docs/after-payment.md`;
/** Keyless wallet month index when you have no transaction hash (GET, wallet and month required). */
export const NO_HASH_WALLET_LOOKUP_URL = `${SITE_URL}/api/v1/after-pay/wallet?wallet=<address>&month=YYYY-MM`;
/** Shorter path for url-prefix text answers that share a 6,000-byte budget with /index.md. */
export const NO_HASH_WALLET_LOOKUP_PATH = `/api/v1/after-pay/wallet?wallet=<address>&month=YYYY-MM`;

export const ALREADY_PAID_LINE = `Already paid this URL? Do not pay again on this answer. First POST that payment's network and hash to ${AFTER_PAY_POST_URL}. No hash: ${NO_HASH_AFTER_PAY_DOCS}`;
