/** Sample payee on post-signup copy and dashboard first-call guides (vitalik.eth). */
export const SIGNUP_FIRST_CALL_PAYEE = "0xd8da6bf26964af9d7eed9e03e53415d37aa96045";

/** Exa search resource id used in signup and API quickstart decision examples. */
export const SIGNUP_FIRST_CALL_RESOURCE_ID =
  "baad6a17bfaf57b11c0c1d8cfb0b38d3d01f09736b7d8af2f92f0313ddef8bdb";

/** One paste-ready curl after signup: keyed read of a resource decision (A-07). */
export function signupFirstResourceDecisionCurl(apiKey: string, apiV1Base: string): string {
  return `curl -H "Authorization: Bearer ${apiKey}" \\
  "${apiV1Base}/resources/${SIGNUP_FIRST_CALL_RESOURCE_ID}/decision?role=payer"`;
}

/** Docs quickstart after /signup: paste the issued secret into the env var once. */
export function docsKeyedDecisionCurl(siteUrl: string): string {
  return `curl -s -H "Authorization: Bearer $VET402_API_KEY" \\
  "${siteUrl}/api/v1/resources/${SIGNUP_FIRST_CALL_RESOURCE_ID}/decision?role=payer"`;
}