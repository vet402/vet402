// 無い道の短い文字（2026-12-28）。打たれた道は写さない（鍵やメールが入りうる）。
import { SITE_URL } from "@/lib/site-url";
import { SHORT_FIND_EXAMPLE, SHORT_FIND_FORM, SHORT_TX_FORM } from "@/lib/short-url/refusal";
import { CHECK_EXAMPLE_URL, FIND_EXAMPLE_URL } from "./entry";

const WHERE_TO_GO = `Start here: ${SITE_URL}/index.md
Check an x402 URL before paying: GET ${CHECK_EXAMPLE_URL}
Find a seller for a job: GET ${FIND_EXAMPLE_URL} Check the one you pick before you pay.
The same as text: ${SHORT_FIND_FORM} with the job in words, for example ${SHORT_FIND_EXAMPLE}
Look at a payment you made: ${SHORT_TX_FORM}
API routes: ${SITE_URL}/docs/api.md
Pages: ${SITE_URL}/llms.txt
`;

export const NOT_FOUND_TEXT = `404 Not Found. vet402 has no page at this address.

${WHERE_TO_GO}`;

/** 頁はあるが文字だけの版が無い住所（`<頁>.md`）。打たれた道は写さない。 */
export const NO_TEXT_VERSION_TEXT = `404 Not Found. vet402 has no text version of this page. Open the same address without .md for the page itself.

${WHERE_TO_GO}`;
