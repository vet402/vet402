// 無い道の短い文字（2026-12-28）。打たれた道は写さない（鍵やメールが入りうる）。
import { SITE_URL } from "@/lib/site-url";
import { SHORT_FIND_EXAMPLE, SHORT_FIND_FORM, SHORT_TX_FORM } from "@/lib/short-url/refusal";
import { CHECK_TEXT_CURL, FIND_EXAMPLE_URL } from "./entry";

const WHERE_TO_GO = `Start here: ${SITE_URL}/index.md
Check a URL before paying: ${CHECK_TEXT_CURL}
As JSON, or for a URL with a ? or a second //: GET ${SITE_URL}/api/v1/check?url=<encoded URL>
Find a seller for a job: GET ${FIND_EXAMPLE_URL} Check the one you pick before you pay.
As text: ${SHORT_FIND_FORM}, like ${SHORT_FIND_EXAMPLE}
After you paid: ${SHORT_TX_FORM}
API routes: ${SITE_URL}/docs/api.md
Pages: ${SITE_URL}/llms.txt
`;

export const NOT_FOUND_TEXT = `404 Not Found. vet402 has no page at this address.

${WHERE_TO_GO}`;

/** 頁はあるが文字だけの版が無い住所（`<頁>.md`）。打たれた道は写さない。 */
export const NO_TEXT_VERSION_TEXT = `404 Not Found. This page has no text version. Open the same address without .md for the page itself.

${WHERE_TO_GO}`;
