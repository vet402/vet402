// もう払った人への 1 行。check・decision の答えと、先頭 URL の文字の答え（src/lib/url-prefix/answer.ts）が同じ文を読む。
import { SITE_URL } from "@/lib/site-url";

export const ALREADY_PAID_LINE = `Already paid this URL? Do not pay again on this answer. First POST its network and transaction hash to ${SITE_URL}/api/v1/after-pay. No hash: ${SITE_URL}/docs/after-payment.md`;
