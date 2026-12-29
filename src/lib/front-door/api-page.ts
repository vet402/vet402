// /docs/api.md: 口の一覧だけの短い文字（2026-12-28）。中身は openapi から生成した表。説明の全文は頁と openapi に任せる。
import { freeRangeSentence } from "@/lib/api/keyless-limits";
import { PRESIGN_CALL_HOW, presignCall } from "@/lib/answer-summary/presign-call";
import { routeIsOff } from "@/lib/docs/off-routes";
import { SITE_URL } from "@/lib/site-url";
import type { ApiRoute } from "./api-routes";
import { API_ROUTES } from "./api-routes.generated";
import { AFTER_PAY_EXAMPLE_BODY, CHECK_EXAMPLE_URL, CHECK_TEXT_CURL, EXAMPLE_SELLER_URL, FIND_EXAMPLE_URL } from "./entry";

const row = (r: ApiRoute) => `- ${r.method} ${r.path}: ${r.summary}`;

export function renderApiMarkdown(): string {
  const live = API_ROUTES.filter((r) => !routeIsOff(r.path));
  const open = live.filter((r) => !r.key);
  const keyed = live.filter((r) => r.key);
  return `# vet402 API routes

Base URL: ${SITE_URL}. One line per route, from the OpenAPI file. Request and answer fields for check, presign, find, after-pay, resolve, decision and track-record: ${SITE_URL}/openapi-core.json. The full file: ${SITE_URL}/openapi.json (about 140,000 tokens) and ${SITE_URL}/openapi.yaml (about 170,000 tokens). Page for people: ${SITE_URL}/docs/api.

## Start with these

- Check a URL before paying, as a few lines of text: \`${CHECK_TEXT_CURL}\`
- The same as JSON, or for a URL with a ? or a second //: \`GET ${CHECK_EXAMPLE_URL}\` Add \`&method=<yours>\` for your method.
- Compare the 402 you hold with that record, before you sign: \`${presignCall({ url: EXAMPLE_SELLER_URL, method: "POST" })}\`. ${PRESIGN_CALL_HOW} summary comes first and says which offers match. Pay when recommendation is ALLOW, accepts[].terms_match is true for the offer you take, and the amount is under your own limit. The signed payment goes in the PAYMENT-SIGNATURE header when that 402 has x402Version 2, and in X-PAYMENT when it has 1.
- Find a seller for a job: \`GET ${FIND_EXAMPLE_URL}\`. Check the one you pick before you pay.
- After you paid: \`POST ${SITE_URL}/api/v1/after-pay\` with \`${AFTER_PAY_EXAMPLE_BODY}\`

${freeRangeSentence()}

## Without an API key

A route under /paid/ or /billing/ asks for a payment with HTTP 402.

${open.map(row).join("\n")}

## With an API key or a bearer token

Send \`Authorization: Bearer <key>\`. Free keys: ${SITE_URL}/signup

${keyed.map(row).join("\n")}
`;
}
