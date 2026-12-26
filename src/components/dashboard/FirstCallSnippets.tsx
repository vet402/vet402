"use client";

import { useMemo, useState } from "react";
import CodeBlock from "@/components/docs/CodeBlock";
import { SITE_URL, allowedSiteOrigin } from "@/lib/site-url";
import {
  SIGNUP_FIRST_CALL_SAMPLE_URL,
  keyedFirstCallDecisionCurl,
  keyedFirstCallHostedMcpJson,
} from "@/lib/docs/signup-first-call";
import { celoExampleDecisionCurl, type CeloPublicExample } from "@/lib/docs/celo-example-snippets";

type FirstCallSnippetsProps = {
  apiKey: string;
  /** Page origin when known (client). Falls back to SITE_URL on the server. */
  origin?: string;
  celoExample?: CeloPublicExample | null;
};

export function FirstCallSnippets({ apiKey, origin, celoExample }: FirstCallSnippetsProps) {
  const [payeeUrl, setPayeeUrl] = useState("");
  const siteOrigin = allowedSiteOrigin(
    origin ?? (typeof window !== "undefined" ? window.location.origin : SITE_URL),
  );

  const curl = useMemo(
    () => keyedFirstCallDecisionCurl(apiKey, siteOrigin, payeeUrl),
    [apiKey, siteOrigin, payeeUrl],
  );
  const mcp = useMemo(
    () => keyedFirstCallHostedMcpJson(apiKey, siteOrigin),
    [apiKey, siteOrigin],
  );
  const celoCurl = useMemo(
    () => (celoExample ? celoExampleDecisionCurl(apiKey, siteOrigin, celoExample) : ""),
    [apiKey, siteOrigin, celoExample],
  );

  return (
    <div className="space-y-6">
      <label className="block space-y-2 text-[0.8125rem]">
        <span className="doc-caption block">Payee URL for the example call (optional)</span>
        <input
          type="url"
          inputMode="url"
          autoComplete="off"
          className="doc-input text-[1.0625rem]"
          placeholder={SIGNUP_FIRST_CALL_SAMPLE_URL}
          value={payeeUrl}
          onChange={(e) => setPayeeUrl(e.target.value)}
        />
      </label>
      <CodeBlock
        label="curl: resolve a URL, then read the decision (keyed)"
        code={curl}
      />
      {celoCurl ? (
        <CodeBlock label="On Celo: keyed decision for a delivered seller" code={celoCurl} />
      ) : null}
      <CodeBlock
        label="Cursor / Claude Desktop mcp.json (hosted MCP with your key)"
        code={mcp}
      />
    </div>
  );
}