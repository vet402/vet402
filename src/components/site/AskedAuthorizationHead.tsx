import CodeBlock from "@/components/docs/CodeBlock";
import { WhatToDoTable } from "@/components/site/WhatToDoTable";
import {
  AUTHORIZATION_RESULT_TABLE_HEAD,
  AUTHORIZATION_RESULT_TABLE_ROWS_PLAIN,
  AUTHORIZATION_STATE_HEAD_CURL,
  AUTHORIZATION_STATE_HEAD_NOTE,
} from "@/lib/x402/asked-pages-head";

export function AskedAuthorizationHead() {
  return (
    <div className="space-y-4">
      <CodeBlock code={AUTHORIZATION_STATE_HEAD_CURL} label="authorizationState on Base USDC (finalized block)" />
      <WhatToDoTable
        head={AUTHORIZATION_RESULT_TABLE_HEAD}
        rows={AUTHORIZATION_RESULT_TABLE_ROWS_PLAIN.map((r) => ({ key: r[0]!, result: r[0], todo: r[1]! }))}
      />
      <p className="doc-p">{AUTHORIZATION_STATE_HEAD_NOTE}</p>
    </div>
  );
}