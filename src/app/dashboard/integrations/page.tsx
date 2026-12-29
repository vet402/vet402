"use client";

import { SITE_URL } from "@/lib/site-url";
import { track } from "@/lib/analytics";
import { useEffect } from "react";

export default function DashboardIntegrationsPage() {
  const base =
    typeof window !== "undefined"
      ? `${window.location.origin}/api/v1`
      : `${SITE_URL}/api/v1`;

  useEffect(() => {
    track("integrations_view");
  }, []);

  return (
    <div className="space-y-8">
      <div>
        <h2 className="dash-title">Integrations</h2>
        <p className="dash-lede">Check a seller before you pay, by REST, MCP or x402 middleware.</p>
      </div>

      <section className="dash-card space-y-3">
        <h3 className="text-[1.0625rem] font-semibold">Direct API</h3>
        <p className="text-[0.8125rem] text-zinc-700">Bearer API key. Read the verdict for the URL you are about to pay.</p>
        <ul className="space-y-1 font-mono text-xs text-zinc-800">
          <li>GET {base}/check?url=</li>
          <li>POST {base}/check/batch</li>
          <li>GET {base}/resources/:resourceId/decision?role=payer</li>
          <li>POST {base}/payments/x402</li>
        </ul>
        <p className="text-[0.8125rem] text-zinc-700">
          The 0 to 100 score calls (<code>/payees</code>, <code>/wallets</code>, <code>/agents</code>,{" "}
          <code>/scores/batch</code>) are deprecated. They still answer, and a score does not say whether a seller&rsquo;s
          URL delivers.
        </p>
        <p className="text-[0.8125rem] text-zinc-700">
          Spec:{" "}
          <a className="underline" href="/docs/api">
            API reference
          </a>
          {" · "}
          <a className="underline" href="https://www.npmjs.com/package/@vet402/sdk">
            npm i @vet402/sdk
          </a>
        </p>
      </section>

      <section className="dash-card space-y-3">
        <h3 className="text-[1.0625rem] font-semibold">MCP</h3>
        <p className="text-[0.8125rem] text-zinc-700">
          Agent runtimes can check a URL before paying: <code>check_resource_decision</code>. With <code>VOUCH_PAYER_PRIVATE_KEY</code> or{" "}
          <code>VET402_WALLET_FILE</code> set,{" "}
          <code>safe_pay</code>, <code>find_and_pay</code> and <code>pay_if_trusted</code> can pay.
        </p>
        <p className="text-[0.8125rem] text-zinc-700">
          <a className="underline" href="https://www.npmjs.com/package/@vet402/mcp-server">
            npm i @vet402/mcp-server
          </a>
          {" · "}
          <a className="underline" href="/docs/api">
            API reference
          </a>
        </p>
      </section>

      <section className="dash-card space-y-3">
        <h3 className="text-[1.0625rem] font-semibold">x402 trust gate</h3>
        <p className="text-[0.8125rem] text-zinc-700">
          Middleware that blocks <code>BLOCK</code> payers and can write settlements back.
        </p>
        <p className="text-[0.8125rem] text-zinc-700">
          <a className="underline" href="https://www.npmjs.com/package/@vet402/middleware">
            npm i @vet402/middleware
          </a>
          {" · "}
          <a className="underline" href="/docs/api">
            API reference
          </a>
        </p>
      </section>
    </div>
  );
}
