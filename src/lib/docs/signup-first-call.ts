/** Sample payee on post-signup and dashboard first-call guides (vitalik.eth). */
export const SIGNUP_FIRST_CALL_PAYEE = "0xd8da6bf26964af9d7eed9e03e53415d37aa96045";

/** One paste-ready curl after signup: the new key is already in the Authorization header. */
export function signupFirstScoreLookupCurl(apiKey: string, apiV1Base: string): string {
  return `curl -s -H "Authorization: Bearer ${apiKey}" \\
  "${apiV1Base}/payees/${SIGNUP_FIRST_CALL_PAYEE}/score"`;
}

/** Docs quickstart after /signup: paste the issued secret into the env var once. */
export function docsKeyedScoreLookupCurl(siteUrl: string): string {
  return `curl -s -H "Authorization: Bearer $VET402_API_KEY" \\
  "${siteUrl}/api/v1/payees/${SIGNUP_FIRST_CALL_PAYEE}/score"`;
}