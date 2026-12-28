// 無い道の短い文字（2026-12-28）。打たれた道は写さない（鍵やメールが入りうる）。
import { SITE_URL } from "@/lib/site-url";
import { SHORT_FIND_EXAMPLE, SHORT_FIND_FORM, SHORT_TX_FORM } from "@/lib/short-url/refusal";
import { CHECK_EXAMPLE_URL, FIND_EXAMPLE_URL } from "./entry";

export const NOT_FOUND_TEXT = `404 Not Found. vet402 has no page at this address.

Start here: ${SITE_URL}/index.md
Check an x402 URL before paying: GET ${CHECK_EXAMPLE_URL}
Find a seller for a job: GET ${FIND_EXAMPLE_URL} Check the one you pick before you pay.
The same as text: ${SHORT_FIND_FORM} with the job in words, for example ${SHORT_FIND_EXAMPLE}
Look at a payment you made: ${SHORT_TX_FORM}
API routes: ${SITE_URL}/docs/api.md
Pages: ${SITE_URL}/llms.txt
`;
