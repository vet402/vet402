import CodeBlock from "@/components/docs/CodeBlock";
import {
  AUTHORIZATION_STATE_HEAD_CURL_UNUSED,
  AUTHORIZATION_STATE_HEAD_LIVE,
  AUTHORIZATION_STATE_UNUSED_LEAD,
} from "@/lib/x402/asked-pages-head";

export function AuthorizationBeforeFullCheck() {
  return (
    <div className="space-y-4">
      <p className="doc-p">{AUTHORIZATION_STATE_UNUSED_LEAD}</p>
      <CodeBlock code={AUTHORIZATION_STATE_HEAD_CURL_UNUSED} label="Unused nonce example (same payer)" />
      <p className="doc-p">{AUTHORIZATION_STATE_HEAD_LIVE}</p>
    </div>
  );
}