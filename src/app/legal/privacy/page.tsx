import type { Metadata } from "next";
import { headers } from "next/headers";
import { LEGAL_PRIVACY_DISPLAY } from "@/lib/legal/document-dates";
import { SUPPORT_EMAIL, SUPPORT_MAILTO } from "@/lib/support";
import { pageMetadata, breadcrumbJsonLd } from "@/lib/seo";
import { safeJsonLd } from "@/lib/util/json-ld";
import { researchIntakeEnabled } from "@/lib/research/intake";
import {
  DECISION_LOG_ENTRY_RETENTION_DAYS,
  FUNNEL_EVENT_RETENTION_DAYS,
  LOOKUP_CALLER_RETENTION_DAYS,
} from "@/lib/cron/log-retention";
import { rwaUsdgLaneOpen } from "@/lib/rwa-usdg-lane";
// 2026-08-13 [m2] の続き: /legal/notice にだけ固有 title を付け、同じ legal/
// 配下の terms と privacy を取り残していた。template が " | vet402" を付けるので、
// ここではサフィックスを書かない。
export const metadata: Metadata = pageMetadata({
  title: "Privacy Policy",
  description:
    "What vet402 collects, what it does not, and how long it is kept — for API customers and for the wallets that appear in public verification results.",
  path: "/legal/privacy",
});

export default async function PrivacyPage() {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  // USDG の支払いの口は環境 RWA_USDG_LANE で開閉する。閉じている間は、その旨を文に足す。
  const usdgLaneOpen = rwaUsdgLaneOpen();
  const breadcrumb = breadcrumbJsonLd([
    { name: "Home", path: "/" },
    { name: "Privacy Policy", path: "/legal/privacy" },
  ]);

  return (
    <main className="rfc-doc px-4 pt-8 pb-4 sm:px-6 md:px-8 md:pt-12">
      <article className="sheet space-y-6 text-[0.8125rem] text-brand">
        <script
          type="application/ld+json"
          nonce={nonce}
          suppressHydrationWarning
          dangerouslySetInnerHTML={{ __html: safeJsonLd(breadcrumb) }}
        />
        <div className="doc-head doc-head-compact">
          <div className="doc-head-col">
            <span>Independent Measurement</span>
            <span>Instrument: privacy policy</span>
            <span>
              {/* この頁のシアン1点。改訂日という事実。 */}
              Revision: <span className="text-signal">{LEGAL_PRIVACY_DISPLAY}</span>
            </span>
          </div>
          <div className="doc-head-col">
            <span>vet402</span>
            <span>x402 Economy</span>
            <span>{LEGAL_PRIVACY_DISPLAY}</span>
          </div>
        </div>
        <h1 className="doc-title mt-8">Privacy Policy</h1>
        <div className="rule-double mx-auto mt-6 w-full max-w-[34ch]" />
        <p className="doc-note text-center">Last updated: {LEGAL_PRIVACY_DISPLAY}</p>

        {/* 2026-09-29 監査 4 周目: GDPR 13 条 1 項 (a) の管理者の身元と連絡先を明記。 */}
        <section className="space-y-2">
          <h2 className="sec-head">Who is responsible for your data</h2>
          <p>
            The controller of the personal data described here — the business that decides why and
            how it is processed — is the operator named in the{" "}
            <a className="doc-link" href="/legal/notice">
              Legal Notice
            </a>
            , which operates vet402. Contact the controller at{" "}
            <a className="doc-link" href={SUPPORT_MAILTO}>
              {SUPPORT_EMAIL}
            </a>
            . In Japan, that operator is the business handling personal information under the Act on the
            Protection of Personal Information (APPI).
          </p>
          <p>
            The operator of vet402 is named in the{" "}
            <a className="doc-link" href="/legal/notice">
              Legal Notice
            </a>
            . Privacy questions or deletion requests:{" "}
            <a className="doc-link" href={SUPPORT_MAILTO}>
              {SUPPORT_EMAIL}
            </a>
            .
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="sec-head">Data vet402 collects</h2>
          <ul className="list-disc space-y-1 pl-5">
            <li>Account email address</li>
            {/* 2026-12-08 Takeshi 承認（仮説 H-DORMANT-KEY-MAIL）。src/lib/onboarding/dormant-key-mail.ts・
                scripts/sql/2026-12-08-key-onboarding-mail.sql。列は owner_id / api_key_id / claimed_at / sent_at / message_id。 */}
            <li>
              <strong>Reminder about an unused API key</strong> (<code>key_onboarding_mail</code>, since
              2026-12-08): if an API key on your account has not been used 72 hours after you created it,
              vet402 may send one email to your account email address with a sample call. It is sent once per
              account at most, and not after the key is 30 days old. The row holds your internal account id,
              the internal id of that key, when vet402 started sending, when it was sent, and the message id
              from Resend. It holds no email address, no message body and no API key
            </li>
            <li>API usage logs (agent IDs, wallet addresses queried, scores returned)</li>
            <li>Customer whitelist/blacklist entries you configure</li>
            {/* 2026-12-28: api_usage / owner_usage / quota_notices / verdict_outcomes / x402_payments / webhooks /
                watchlist_entries / x402_payee_watchers / dashboard_sessions / decision_idempotency（src/lib/db/schema.ts）。 */}
            <li>
              <strong>Usage meter and quota notices</strong> (<code>api_usage</code>, <code>owner_usage</code>,{" "}
              <code>quota_notices</code>): a count per API key and month, a count per account and month, and, when an
              account gets close to its monthly quota or reaches it, the internal account id, the month, which of the two
              it was and the time
            </li>
            <li>
              <strong>Outcome reports</strong> (<code>verdict_outcomes</code>): when you report with an API key what
              happened after a score, the outcome type, the wallet the score was about, the internal id of your key, the
              note and the evidence link you sent, and when it was recorded
            </li>
            <li>
              <strong>Payments you report with an API key</strong> (<code>x402_payments</code>): the paying wallet
              address, the transaction hash, the network, the amount you reported, the amount read from the chain and
              whether the two match, the token, the receiving address, the resource text you sent, the internal id of your
              key, whether a signature proved control of the wallet, the time of the transaction and the time the report
              arrived. The signature is not stored. These rows have no scheduled deletion, and they stay with the internal
              key id after the account is deleted
            </li>
            <li>
              <strong>Webhooks, watchlist entries and payee watchers you set up</strong> (<code>webhooks</code>,{" "}
              <code>watchlist_entries</code>, <code>x402_payee_watchers</code>): the webhook URL, its signing secret and
              its event types, the targets you watch with the last result, and the internal id of your key
            </li>
            <li>
              <strong>Dashboard sign-in sessions</strong> (<code>dashboard_sessions</code>): a one-way hash of the sign-in
              token, the internal id of your key, and when the session started and expires. A scheduled job deletes
              expired sessions
            </li>
            <li>
              <strong>Stored answers for a repeated decision request</strong> (<code>decision_idempotency</code>): when a
              call with an API key to <code>/api/v1/resources/{"{id}"}/decision</code> carries an{" "}
              <code>Idempotency-Key</code> header, vet402 stores the answer under a one-way hash of the request details.
              The answer can include the payer address given in the request. The same request gets that answer for 10
              minutes, unless a block list change affects it. In that case vet402 computes the answer again and stores the
              new one. Expired rows are deleted when a later answer is stored
            </li>
            <li>Billing metadata via Stripe (vet402 does not store card numbers)</li>
            {/* 2026-12-08 privacy D4: x402_overage_payments（src/lib/paid-check/ledger.ts）。列は network / rail / payer /
                amount_atomic / tx / route / is_own_wallet / settled_at。消す仕組みは無い。 */}
            <li>
              <strong>Payment records for paid API calls</strong> (<code>x402_overage_payments</code>): for each call paid
              over x402 or MPP, the network, the payment rail, the paying wallet address, the amount, the transaction
              reference, the API route that was paid for, when it settled, and whether the payer was one of
              vet402&apos;s own wallets. vet402 keeps these as the record of what was paid. The row holds no IP
              address, no User-Agent and no query of the request. For a payment over MPP that got no verdict,{" "}
              <code>mpp_unused_prepaid</code> also holds the network, the paying wallet address, the receiving address, the
              amount, the transaction signature, the API route, the reason and the time. After a refund it also holds the
              refund time and transaction
            </li>
            {/* 2026-12-28: payment_approval_requests（src/lib/approve/store.ts・get.ts・constants.ts）。 */}
            <li>
              <strong>Payment approval links</strong> (<code>payment_approval_requests</code>): an agent can ask vet402
              for a link where a person approves a payment. vet402 then stores the full URL to be paid, the method, the
              network, the token, the amount and the receiving address. It also stores the payment terms from the
              seller&apos;s 402 answer, the vet402 verdict, a payment nonce, the short purpose text if the agent sent one,
              and one-way hashes of the two access tokens of the link. A link that nobody approves expires after 15
              minutes. When you approve, vet402 also stores your paying wallet address and the signed payment header.
              vet402 gives that header to the agent once and then deletes it from the row. A header that was not picked up
              cannot be given out later than 10 minutes after the approval. vet402 deletes it the next time that approval
              is opened, or the next time an agent asks for the status of any approval. The rest of the row stays
            </li>
            {/* 2026-12-23 オーナー承認（13:41）。payment_authorizations（src/lib/db/schema.ts・src/lib/payments/core）。 */}
            <li>
              <strong>Payment authorization records</strong> (<code>payment_authorizations</code>): for signed x402
              payments sent to vet402 for a paid API call, a paid data page or vet402 Pro, the network, the paying wallet
              address, the payment nonce, a one-way hash of the signed payment, the receiving address, the token, the
              amount, the time limits of the signature, what the payment was for, its state, any error or refusal reason,
              the payment service&apos;s response (which can repeat the paying wallet address, the amount and the
              transaction reference), the transaction reference, and when each step happened. Payments that failed, were
              refused or were not used can also have a row. For a paid seller check, a paid search or a paid data page,
              what the payment was for is the full request URL, so the row holds the URL, the search words or the wallet
              address you looked up, and anything else you put in that URL, next to the paying wallet address. For keyless
              calls paid past the free daily limit, it is the route address, which can include the id of the record you
              asked for, and a one-way hash of the query. For vet402 Pro, it is the internal account id, with the internal
              id of the API key when the payment was made with a key. vet402 uses this record to return the result when
              the same payment is sent again, and to avoid charging it twice. The row holds no signature, no IP address
              and no User-Agent
            </li>
            {/* 2026-12-23 オーナー承認（13:41）。src/lib/billing の seller-plan・pro-usdc・pro-keyless の表。 */}
            <li>
              <strong>Seller plan and Pro payment records</strong> (<code>seller_plan_authorizations</code>,{" "}
              <code>seller_plan_grants</code>, <code>pro_usdc_grants</code>, <code>pro_keyless_wallets</code>): for a
              seller plan payment, the host name the plan is for, the plan tier, the paying wallet address and the same
              kinds of payment details as above, and when the paid period ends. For vet402 Pro paid in USDC, the internal
              account id, a reference to the payment and when the paid period ends. When Pro is bought without an API key,
              vet402 also keeps which account belongs to the paying wallet address. For a seller plan,
              vet402 also keeps the host that proved control, the method, the time it was first proven and a one-way hash of
              the proof token (<code>seller_plan_proofs</code>). When a proof token is issued, it keeps the host, a one-way
              hash of the token and its expiry time (<code>seller_plan_challenges</code>). For a seller plan payment it
              refused, it keeps the paying wallet address and nonce (<code>seller_plan_browser_refused_nonces</code>). When a wallet that
              bought Pro signs a message to get a new key, it keeps a one-way hash of that message, the wallet address and
              the time (<code>pro_keyless_recovery_uses</code>). The rows hold no signature, no IP
              address and no User-Agent
            </li>
            <li>
              Request metadata for security and rate-limiting — including the IP address a request
              is made from — kept only as long as needed to run those controls. The raw IP address
              stored with a free verification request is cleared after 90 days.
            </li>
            <li>
              The public blockchain addresses and ERC-8004 agent identifiers vet402 scores, together
              with the on-chain activity vet402 reads about them and the scores vet402 derives (see{" "}
              <a className="doc-link" href="#scored-third-parties">
                people vet402 scores who are not its customers
              </a>{" "}
              below)
            </li>
            <li>
              If you ask vet402 to correct a score, whatever you send vet402 to make that case — which may
              include an email address and a wallet signature you provide voluntarily
            </li>
            {/* 2026-09-04 外部監査 E・P1-12: 3 つの保存先が未開示だった。列は実測。 */}
            <li>
              <strong>Record notifications you asked for</strong> (<code>record_subscriptions</code>):
              the email address you entered, which endpoint record it follows, what kind of
              notification it is, the free-text reason you gave if you gave one, the last verdict vet402
              notified you about, and a one-way hash of the IP address the request came from (used
              to rate-limit sign-ups, never stored in the clear)
            </li>
            <li>
              <strong>Notification consent</strong> (<code>record_subscriptions</code>): a one-way
              hash of the link vet402 emailed you to confirm or stop record notifications, and when you
              confirmed or unsubscribed. Nothing but the confirmation email is sent until you
              confirm, and every notification carries a one-click unsubscribe link
            </li>
            <li>
              <strong>Waitlist entries</strong> (<code>waitlist_entries</code>): the email address
              you entered, which offering you registered interest in, the listing host you entered
              if you entered one (stored at the start of the note), since 2026-12-07 the{" "}
              <code>utm_source</code> tag of the page you signed up from if it had one (stored on the
              next line of the note, and kept only when it is 1 to 64 letters, digits, hyphens or
              underscores), and the free-text note you added if you added one. The entry holds no IP
              address and no full page URL
            </li>
            {researchIntakeEnabled() ? (
              <li>
                <strong>Research answers</strong> (<code>research_intake_answers</code>): the written answers
                you sent from the research form, whether vet402 may quote one sentence without a name, and when
                you sent them. No name, email, IP address or account is stored with them
              </li>
            ) : null}
            <li>
              <strong>Pre-publication notices to sellers</strong>: the business contact email
              address vet402 wrote to, the seller&apos;s name and endpoints, the measurement facts in the
              message, and any reply. See{" "}
              <a className="doc-link" href="#seller-notices">
                emails vet402 sends to sellers before vet402 publishes
              </a>{" "}
              below
            </li>
            {/* 2026-10-07: Hermes プラグインの呼び出しを UA で数える表。2026-10-11: 鍵なしの呼び出しの全部を、決まった名前に
                寄せて数える（src/lib/api/client-usage.ts）。保存する列は day / client / route / count だけ。
                2026-10-28: MCP の入口（/mcp）の initialize と tools/call も同じ表に数える（route は mcp:*、client は
                mcpClientUsageLabel が選ぶ cursor・grok-bot・claude・chatgpt・paybox を足した）。 */}
            <li>
              <strong>Key-less API call counts</strong> (<code>client_usage_daily</code>): for
              requests to the public resolve and decision APIs, to the seller check (<code>GET /api/v1/check</code>,
              route <code>rest:check</code>) and to its presign form (<code>POST /api/v1/check/presign</code>, route{" "}
              <code>rest:presign</code>) made without an API key, a count per UTC day, client name and API route. Since 2026-12-06 a key-less call made by the{" "}
              <code>safePay</code> function of <code>@vet402/sdk</code> is counted under the route{" "}
              <code>rest:safepay</code> instead. The same table also counts key-less answers from seller search (
              <code>GET /api/v1/find</code> as <code>rest:find</code>, <code>/api/v1/paid/find</code> as{" "}
              <code>paid:find</code>). It also counts requests for <code>/.well-known/agent-card.json</code>,{" "}
              <code>/.well-known/agent.json</code>, <code>/llms.txt</code>, <code>/llms-full.txt</code> and{" "}
              <code>/.well-known/x402</code>, under routes that start with <code>discovery:</code>. Since 2026-12-27 it also
              counts seller checks opened as https://vet402.com/ followed by a seller URL, under the route{" "}
              <code>rest:url-prefix</code>. Since 2026-10-28 the same table also counts calls to
              the MCP server at https://vet402.com/mcp and https://vet402.com/mcp/pay that are answered with HTTP 200, under the
              routes <code>mcp:initialize</code>, <code>mcp:check_x402_seller</code>,{" "}
              <code>mcp:check_my_x402_endpoint</code>, <code>mcp:find_x402_sellers</code> and{" "}
              <code>mcp:safe_pay_plan</code>. Since 2026-12-23 it also counts calls under the route{" "}
              <code>mcp:gateway_pay_plan</code>. The
              client name is one of a short fixed list:{" "}
              <code>vet402-hermes/</code>, <code>vet402-sdk/</code>, <code>vet402-mcp/</code>,{" "}
              <code>vet402-codex/</code>,{" "}
              <code>vet402-n8n/</code>,{" "}
              <code>vet402-opencode/</code>,{" "}
              <code>vet402-openclaw/</code>,{" "}
              <code>vet402-solana-agent-kit/</code>,{" "}
              <code>vet402-crewai/</code>,{" "}
              <code>vet402-copilot/</code>,{" "}
              <code>vet402-cline/</code>,{" "}
              <code>vet402-goat/</code>,{" "}
              <code>vet402-agents/</code>,{" "}
              <code>vet402-openhands/</code> or{" "}
              <code>vet402-qwen-code/</code>{" "}
              followed by a version number for the tools vet402 publishes,{" "}
              <code>innovation-lab-vet402-check/</code>,{" "}
              <code>olas-mech-vet402-check/</code>,{" "}
              <code>roma-mcp-x402-check/</code>,{" "}
              <code>near-x402-pay-vet402-check/</code>,{" "}
              <code>game-vet402-check/</code> or{" "}
              <code>elizaos-plugin-vet402-check/</code> followed by a
              version number or <code>other</code> for tools vet402 wrote for other projects, <code>self-monitor</code> for
              the monitoring tools vet402 runs itself, <code>crawler</code>, <code>site</code> for
              calls made by pages on vet402.com, <code>browser</code>, <code>other</code>, or{" "}
              <code>rate_limited</code> when a key-less call hits the per-IP limit, or{" "}
              <code>keyless_daily_limit</code> when a key-less call (a seller check on /api/v1/check or the /check
              page, a decision, or an MCP tool other than check_x402_seller) is past the free limit for that
              UTC day (HTTP 402 when a payment rail is configured, HTTP 429 when it is not, and an MCP tool
              error under the route <code>mcp:</code> and the tool name, or <code>mcp:other_tool</code>, and since 2026-12-27 a seller
              URL put after https://vet402.com/ (HTTP 429), counted under the route <code>rest:check</code>), or{" "}
              {/* 2026-12-14: src/lib/keyless-daily/usage.ts の使い切りの数 */}
              <code>keyless_daily_limit_reached</code> when a key-less caller uses the last free call of that
              UTC day (once per caller and day, with no IP address), or{" "}
              {/* 2026-12-13 オーナー承認（特命A経由 08:42）。src/lib/keyless-daily/limit-ref.ts */}
              <code>keyless_limit_ref_key</code> when an API key is created within 7 days from the sign-up link
              given in that limit answer, or <code>keyless_limit_paid_same_day</code> when a caller that used up
              the free limit pays for a call on the same UTC day (the sign-up link carries a signed random
              reference with no IP address or User-Agent, and vet402 keeps only its random part for 8 days to
              count it once). MCP
              calls can also get <code>cursor</code>, <code>grok-bot</code>, <code>claude</code>,{" "}
              <code>chatgpt</code> or <code>paybox</code>. vet402 reads the User-Agent header, the client
              name an MCP client sends when it connects, and for browsers whether the request came
              from a vet402.com page, only to pick that name. Since 2026-11-26,{" "}
              <code>client_usage_daily_network</code> holds a count per UTC day, client name, API route
              and network when the network is known from the endpoint record. vet402 does not store the User-Agent text, the
              IP address, the URL or query being looked up, or any API key with these counts
            </li>
            {/* 2026-12-07 Takeshi 承認「記録する」。src/lib/api/client-referer.ts・scripts/sql/2026-12-07-client-referer-daily.sql */}
            <li>
              <strong>Calling site counts</strong> (<code>client_referer_daily</code>, since 2026-12-07): for
              key-less calls counted under <code>browser</code> (a browser page on another site), a count per
              UTC day, API route and the hostname of the page that made the call, taken from the Origin
              header or, when it is missing, the Referer header. Only the hostname is kept (for example{" "}
              <code>shop.example.com</code>): not the path, query, port or full URL. A missing or unreadable
              value, or an IP address, is stored as <code>(none)</code>, and after 200 hostnames in one day
              further ones are counted as <code>(other)</code>. vet402 uses this to learn which sites embed
              its checks
            </li>
            {/* 2026-12-14 特命A の発注（オーナー 14:21 承認の方針）。src/lib/api/host-lookup.ts・scripts/sql/2026-12-14-host-lookup-daily.sql */}
            <li>
              <strong>Checked host counts</strong> (<code>host_lookup_daily</code>, since 2026-12-18): when a
              seller check (<code>/api/v1/check</code>, the <code>/check</code> page, a seller URL put after
              https://vet402.com/, <code>/api/v1/decision</code>,{" "}
              <code>/api/v1/resources/{"{id}"}/decision</code> or an MCP tool that takes a seller URL) returns an answer,
              vet402 adds one to a count per UTC day, host name of the checked URL and caller kind (
              <code>self-monitor</code>, <code>keyed</code>, <code>mcp</code>, <code>crawler</code>,{" "}
              <code>site</code>, <code>browser</code> or <code>other</code>) so that it can tell a seller how
              often their host was checked, and stores no IP address or hash of it, URL path or query, API key
              or key id, or account id with this count
            </li>
            {/* 2026-12-07 Takeshi 承認（14:48「推奨で」）。scripts/sql/2026-12-07-client-usage-keyed-paid.sql の 3 表
                （src/lib/api/client-usage-keyed.ts）。週の表は GET /api/v1/usage/weekly（client-usage-weekly.ts）。
                鍵や口座を消すときの api_key_entry の扱いは docs/operations/account-deletion.md。 */}
            <li>
              <strong>Keyed and paid API call counts</strong> (since 2026-12-07): some calls are also
              counted under the same fixed client names in three more tables.{" "}
              <code>client_usage_keyed_daily</code> holds a count per UTC day, client name and API route
              or MCP tool for calls made with a valid API key that got an HTTP 2xx answer.{" "}
              <code>client_usage_paid_daily</code> holds a count and
              the amount paid per UTC day, client name, API route and payment rail (<code>x402</code> or{" "}
              <code>mpp</code>) for calls paid over x402 or MPP that got an HTTP 200 answer. <code>api_key_entry</code> holds one row
              per API key: the internal key id, the client name and API route of the first call made with
              that key after this record began, and the UTC day of that call. It is used to count new keys
              per client. vet402 picks the client name for these calls from the User-Agent header the same
              way as for key-less calls. vet402 does not store the User-Agent text, the IP address, the URL
              or query being looked up, the API key or its hash, or the paying wallet with these counts.{" "}
              <code>/api/v1/usage/weekly</code> returns these counts summed per client name for one UTC
              week, with no key id, owner, User-Agent or IP address. For a client whose keys that week
              belong to fewer than 3 key owners, the keyed call count and the new key count are withheld,
              and paid counts are withheld for a client with 1 or 2 paid calls or when fewer than 3 wallets
              paid that week
            </li>
            <li>
              <strong>Site usage counts</strong> (<code>site_events_daily</code>): when a page on
              vet402.com is opened, or a link, copy button or sign-up step on it is used, a count per
              UTC day, event name, page group (for example <code>/docs/api</code> or{" "}
              <code>/blog/[slug]</code>) and source group (for example <code>google</code>,{" "}
              <code>github</code>, <code>direct</code> or <code>internal</code>, taken from the hostname
              of the page that linked here). When a reservation form on <code>/sellers/plan</code>, <code>/data/risk</code> or{" "}
              <code>/watch</code> is sent (since 2026-12-08), the source group is instead the form kind and,
              if it was not recorded, a failure class (for example <code>seller_retest</code> or{" "}
              <code>seller_retest.invalid</code>); the email, host and note typed into the form are not part
              of this count. For some events on the home page, the navigation and <code>/docs/mcp</code>, the
              source group is instead a fixed label set by the page: the verdict shown (<code>ALLOW</code>,{" "}
              <code>WARN</code> or <code>BLOCK</code>) for <code>home_verdict</code>, the kind of button used
              (for example <code>full_record</code> or <code>copy_curl</code>) for <code>home_cta</code>, the
              kind of link for <code>nav_check_click</code>, the kind of error or result state for the home
              check, or the id of the copied prompt. The URL typed into the check is not part of this count. When the home page is
              opened from a link that has a <code>utm_source</code> tag, the source group of the home page view (
              <code>lp_view</code>) is the name in that tag if it is one of <code>x</code>, <code>github</code>,{" "}
              <code>npm</code>, <code>linkedin</code>, <code>discord</code>, <code>telegram</code>,{" "}
              <code>newsletter</code>, <code>docs</code> or <code>youtube</code>. On every other visit, the source group of that view is <code>internal</code>. Another value in that tag is not sent or
              stored with this count. The browser reports these page counts to vet402.com itself. For these page counts, vet402 reads
              the User-Agent and origin headers only to skip bots and requests from other sites, and
              stores no IP address, User-Agent text, full URL, query, cookie or identifier with these
              counts, so a count cannot be tied to a person. When <code>/sellers/plan</code> is opened with a{" "}
              <code>host</code> query parameter that names a host on the vet402 seller list (since 2026-12-19),
              vet402 counts that host name and the visit per UTC day in <code>site_events_daily</code> under the
              event <code>seller_plan_host_view</code>, with path <code>/sellers/plan</code> and source set to
              that host name. vet402 does not store a visitor identifier with that count. Other values of{" "}
              <code>host</code>, including empty or not on the list, are not counted that way. For a host on the seller list, vet402 also keeps
              a count of visits to the seller page for that host per UTC day in <code>seller_page_views_daily</code>,
              holding that day, the host name and the count, with no IP address, User Agent, hash, cookie
              or identifier, and a scheduled job deletes rows older than 400 days. vet402&apos;s servers also add these counts per UTC day to{" "}
              <code>site_events_daily</code>. (1) MCP steps outside a session, and MCP requests stopped by the per-minute limit: the step, tool
              name and failure reason. (2) 400 and 404 answers of the check, presign, find and decision APIs, and of a seller URL put after{" "}
              https://vet402.com/: the API route, status and reason. (3) The first of the check, decision and MCP entries that answered a key-less
              caller in a UTC week, and whether that caller was marked as active the previous week. (4) Answers at https://vet402.com/find/ followed
              by search words. Each count also holds a client name from a fixed list and, except for (3), whether an API key was sent. vet402 picks
              that name from the User-Agent header and, for MCP, from the name the client sends. The reasons are fixed words written by vet402. The
              URL, the search words, the IP address, the User-Agent text and any identifier are not stored with these counts. They are kept without an
              expiry date.
            </li>
            <li>
              <strong>Public usage stats</strong> (<code>/stats</code> and <code>/api/v1/stats/public</code>,
              since 2026-11-30): totals for the last 7 and 30 UTC days, read from the counts above and from
              the key and plan tables. They show totals per route, tool and client name. They do not show a person,
              an account, a key or a seller. Keyed call totals are withheld when fewer than 3 key owners made
              them. No cookie and no IP address is used to make them
            </li>
            {/* 2026-12-08 privacy D3: keyless_daily_usage（src/lib/keyless-daily/usage.ts）。ip_hash は
                keylessDailyIpHash = sha256(週の salt + IP)。前日より古い行は purge-logs が消す（src/lib/cron/log-retention.ts）。 */}
            <li>
              <strong>Key-less daily free limit</strong> (<code>keyless_daily_usage</code>, since 2026-11-30): to apply
              the daily free limit to key-less calls, a count per UTC day for each{" "}
              <code>sha256(salt + IP address + line break)</code>, using the weekly salt described below. The IP address itself is
              not stored. Calls to the check and decision API routes have their own count. For decision calls sent with an API key of a Free
              account, a count per UTC day for each <code>sha256(account id)</code>, to apply the free daily decision calls of
              that account.
              Starting 2026-12-09 (03:00 UTC), a daily scheduled job deletes the rows for UTC days before the previous day
            </li>
            {/* 2026-12-12 / 2026-12-31: keyless_decision_caller_days（src/lib/api/weekly-pro-meter.ts）。塩は日替わり。
                週の「初めての入口」は site_events_daily の entry_first_call（src/lib/kpi/entry-counts.ts）。 */}
            <li>
              <strong>Key-less caller counts by UTC day</strong> (<code>keyless_decision_caller_days</code>, since
              2026-12-12): for key-less calls that got an answer on check, decision, resource decision and MCP tools, a
              count per UTC day for each <code>sha256(salt + IP address + line break)</code>. The salt is deleted when the UTC day
              changes, so the same caller cannot be tied across days. The IP address and User-Agent are not stored. Count
              rows older than 90 days are deleted. vet402 monitors, the site and crawlers are left out
            </li>
            {/* 2026-12-18 trust layer P1a / 2026-12-31: funnel_events（src/lib/kpi/funnel-events.ts の tools/call 3 道具、
                src/lib/kpi/mcp-steps.ts の接続段）。purge は log-retention.ts の FUNNEL_EVENT_RETENTION_DAYS。 */}
            <li>
              <strong>MCP tool funnel events</strong> (<code>funnel_events</code>, since 2026-12-18): when someone calls
              the MCP tools <code>check_x402_seller</code>, <code>find_x402_sellers</code> or <code>safe_pay_plan</code>{" "}
              at https://vet402.com/mcp or https://vet402.com/mcp/pay with a valid API key or an <code>Mcp-Session-Id</code> header,
              vet402 stores one row per call with the UTC day, the tool name and when it
              happened. The caller is stored only as <code>caller_hash</code>, an HMAC-SHA256 digest of that UTC day
              together with either the internal id of a valid API key or the <code>Mcp-Session-Id</code> header (up to
              128 characters). The raw API key, the session id text and the IP address are not stored. vet402 uses these
              rows to count how those tools are used in the discovery funnel. Rows older than{" "}
              {FUNNEL_EVENT_RETENTION_DAYS.toString()} UTC days are deleted by the daily purge job. When a client connects to{" "}
              https://vet402.com/mcp or https://vet402.com/mcp/pay with a protocol version that has sessions, vet402 answers with a random{" "}
              <code>Mcp-Session-Id</code>. Crawlers and vet402&apos;s own checks get none. The id is used only for counting. For requests with a
              session id, vet402 also stores one row when the connection opens, when the tool list is read, when a tool answers, and when either of
              those two requests fails. Each row holds the UTC day, the time, a <code>caller_hash</code> made from the session id, and a fixed label.
              The label names the step and, depending on the step, the tool, a client name from a fixed list, whether an API key was sent, or a failure
              reason from a fixed list. The tool input is not stored. These rows are deleted on the same 35-day schedule.
            </li>
            <li>
              <strong>Weekly key-less caller counts</strong>: for key-less API requests, vet402 uses a
              secret salt that is replaced every week. For each request vet402 computes{" "}
              <code>sha256(salt + IP address + line break + User-Agent)</code> with that week&apos;s salt; the IP address
              and User-Agent are not stored. vet402 keeps the digest, the UTC calendar dates it appeared
              on, and the number of calls on each date. It also keeps whether bloom-filter positions carried from the prior
              week mark the caller as active the previous week. During the week it writes those positions into the following week&apos;s
              table and does not keep the previous week&apos;s salt. When vet402 closes a UTC week it deletes
              that week&apos;s salt, digests, and carry bits for that week. Only five counts remain in the weekly table: how
              many distinct callers, how many called the key-less API on 2 or more UTC days in the week,
              how many were marked as also calling the key-less API the previous week, how many calls were made in
              total, and how many calls the most active caller made. Those counts hold no
              hash, IP address, or User-Agent and are kept without an expiry date. The daily count of first entries described under{" "}
              <strong>Site usage counts</strong> also remains. It holds no hash, IP address or User-Agent.
            </li>
            {/* 2026-10-26 Takeshi 承認。レビュー: 公開は持ち主の人数。締まった月だけを、
                翌月 3 日 00:00 UTC 以降の最初の読み取りで固定する。削除すると鍵 id は新しい
                uuid に替わり、relation_snapshot と日ごとの件数は残る。api_usage は課金の記録として残る。
                2026-12-03: 鍵つきの seller check（GET /api/v1/check と GET /api/v1/decision）も同じ表。課金は変えない。
                2026-12-16: 除く鍵の説明は実装どおり。NULL は self 扱いしない。public-stats.ts と client-usage-weekly.ts は
                owner_relation IS DISTINCT FROM 'self'（self だけ除く）、月次（decision-usage.ts freezeMonthlyDecisionUsage）は何も除かず区分ごと。 */}
            <li>
              <strong>Keyed decision counts</strong> (<code>decision_usage_daily</code>): for decision
              answers made with an API key, a count per key, per UTC day and per chain of the listing
              looked up. Seller checks made with an API key on <code>GET /api/v1/check</code> and <code>GET /api/v1/decision</code> are counted in the same table, per key, per UTC day and per chain. Since 2026-12-26 the same row also holds the number of URLs in <code>POST /api/v1/check/batch</code> that got an ALLOW, WARN or BLOCK verdict. No URL is stored. The row holds no email address and no name, and it is kept apart from the
              usage meter for billing. An operator may label a key by hand as <code>self</code>,{" "}
              <code>related</code>, <code>external</code> or <code>prezenti_grantee</code>{" "}
              (<code>api_keys.owner_relation</code>) to tell calls by vet402 and people close to it from
              calls by others. A new key created later for the same account gets the label of the
              other keys of that account, revoked keys included, if those keys carry one and the same label. If not, the new
              key stays unlabeled. An unlabeled key is not treated as <code>self</code>. Where a public count
              leaves keys out, it leaves out keys labeled <code>self</code>: <code>/stats</code> and{" "}
              <code>/api/v1/stats/public</code> leave them out of keyed call totals, key counts and paid plan
              counts, and <code>/api/v1/usage/weekly</code> leaves them out when it counts key owners for the
              fewer-than-3 rule and when it counts Pro purchases. Keys labeled <code>related</code>,{" "}
              <code>external</code> or <code>prezenti_grantee</code> and unlabeled keys are counted there. The
              public monthly table below leaves no relation out: each relation has its own row, and unlabeled
              keys are in the unclassified row. <code>prezenti_grantee</code> is set for an owner matched by hand to a
              public record of a Prezenti grant, such as a post on the Celo Forum. Deleting an account
              replaces the key id on these rows with a new random id, and all rows of that account
              share one new random owner id, so the account still counts as one owner. The relation
              label stored at deletion (<code>relation_snapshot</code>) and the count for each UTC day
              remain. The
              billing count in <code>api_usage</code> keeps the original key id and is kept as a
              billing record.
            </li>
            <li>
              <strong>Consented decision entries</strong> (<code>decision_log_entries</code>): if a key holder agrees in
              writing, vet402 keeps one entry for each Celo decision made with that key. An entry holds the time, the key
              id and a hash of it, the chain, the seller URL without its query string, the payee address when there is one (the one sent with the request, or else the one in vet402&apos;s record), the
              verdict (ALLOW, WARN or BLOCK), the API used, and the Celo transaction hash if the caller reports one.
              vet402 shares these entries and the name the key holder agreed to with Prezenti, the program that funds
              part of the Celo work, so it can check that independent teams use vet402. Without that agreement no
              entry is written. The key holder can withdraw at any time, and vet402 then deletes the entries it holds.
              Copies already given to Prezenti stay with Prezenti. Entries are deleted after{" "}
              {DECISION_LOG_ENTRY_RETENTION_DAYS.toString()} days.
            </li>
            {/* 2026-12-24: 鍵つきの支払い前 hook（POST /api/v1/check/presign）の件数。src/lib/api/hook-usage.ts。課金と無料枠は変えない。 */}
            <li>
              <strong>Keyed payment hook counts</strong> (<code>hook_usage_daily</code>, since 2026-12-24): for answers
              from <code>POST /api/v1/check/presign</code> made with an API key, a count per key, per UTC day and per
              chain that the caller chose. The row holds no email address, no name, no URL and no part of the 402 response, and it
              is kept apart from the usage meter for billing. Deleting an account replaces the key id and the owner id on
              these rows in the same way as on the keyed decision counts, and the relation label and the count for each
              UTC day remain.
            </li>
            <li>
              <strong>Public monthly table</strong> (
              <a className="doc-link" href="/usage/monthly">
                /usage/monthly
              </a>
              , <code>/api/v1/usage/monthly</code>): for one chain on the published list, decision
              answers and payment hook answers made with a key are summed separately by relation for a UTC month after that month has
              closed. The first read at or after 00:00 UTC on the 3rd day of the next month stores
              the figures, and later reads return that stored copy. The relations are{" "}
              <code>self</code>, <code>related</code>, <code>external</code>,{" "}
              <code>prezenti_grantee</code>, and unclassified. A
              labeled relation shows the number of owners and the three counts. An owner across the three
              uses counts once. A labeled relation
              with fewer than 3 owners shows {"<3"} and leaves the three counts out. An unclassified
              relation shows the number of owners and leaves the three counts out. Fewer than 3
              unclassified owners shows {"<3"}. This table lists keyed decision answers, keyed payment hook answers and keyed batch check answers. Key-less
              call counts by network are kept in <code>client_usage_daily_network</code> and are not
              listed here. The table leaves out the key, the email address, and the name.
            </li>
            {/* 2026-12-08 privacy D6: safepay_reports（src/lib/safepay-reports/intake.ts）と priority_retest_requests
                （src/lib/observatory/priority-retest.ts。url は目録に載った掲載の URL と一致したものだけ入る）。 */}
            <li>
              <strong>Purchase receipts sent to vet402</strong> (<code>safepay_reports</code>, since 2026-12-06): when a
              buyer sends vet402 a signed receipt of a paid call, vet402 stores the network, the transaction hash, the
              seller&apos;s hostname, the URL that was bought with its query, fragment and any user name or password
              removed (for receipts received from 2026-12-09), the seller&apos;s payout address, the amount, whether the call was delivered,
              the HTTP status, a SHA-256 hash of the receipt, how the signature was checked, and the block number, and when vet402 received it. It
              does not store the paying wallet address or the receipt itself.{" "}
              <strong>Priority re-measure requests</strong> (<code>priority_retest_requests</code>): the listing URL as it
              appears in the public catalog, the method, hostname, network and payout address of that listing, the
              payment reference, and when each step was due and done
            </li>
            <li>
              <strong>Disputes</strong> (<code>disputes</code>): the endpoint the dispute is about,
              the subject and reason you wrote, and the wallet address plus the signed message and
              signature that prove control of it. This table holds no email address; if you write to
              support instead, that correspondence lives in the support inbox
            </li>
            {/* 2026-12-09: 未開示だった 5 表（src/lib/db/schema.ts）。decision_lookup_callers は src/lib/decision/lookup-caller.ts と
                src/lib/cron/log-retention.ts、badge_fetch_daily は src/lib/badge/fetch-stats.ts、trade_dispute_legs は
                POST /api/v1/observatory/disputes/trade（src/lib/observatory/trade-dispute-store.ts）。 */}
            <li>
              <strong>Distinct decision callers</strong> (<code>decision_lookup_callers</code>): to count how many
              different API key owners asked for the decision on an endpoint in a UTC day, one row per endpoint, UTC day and
              caller hash. The hash is a keyed HMAC of the internal id of the account that owns the API key, and the same
              account has the same hash on different days. Calls without an API key add no row. The account id and
              the key are not stored in the row. Rows older than {LOOKUP_CALLER_RETENTION_DAYS.toString()} days are deleted
            </li>
            <li>
              <strong>Verified payees and agent passports</strong> (<code>verified_payees</code>,{" "}
              <code>agent_passports</code>): when you prove control of a payout wallet, or of the wallet of an
              ERC-8004 agent, by signing vet402&apos;s message, vet402 stores the wallet address (and the agent id),
              the name and URL you entered, the signature, the issue time in the signed message, and when it was
              verified. These fields make up the public profile and badge
            </li>
            <li>
              <strong>Badge loads</strong> (<code>badge_fetch_daily</code>): when a vet402 badge image is loaded, a
              count per UTC day, badge kind (address, agent, endpoint or host) and the hostname of the page that
              showed it, taken from the Referer header. vet402 keeps the hostname and not the path, query or full URL.
              A missing value or an IP address is stored as <code>(none)</code>
            </li>
            <li>
              <strong>Signed trade claims</strong> (<code>trade_dispute_legs</code>): when a buyer or seller sends
              a signed claim about a trade (<code>POST /api/v1/observatory/disputes/trade</code>), vet402 stores the
              trade id, which side sent it, the network, the payer, receiver, payment operator and signer addresses,
              the payment transaction, the delivery claim, the body hashes and seller receipt fields if sent, the
              commitment, the issue time and when vet402 accepted it. The claims for a trade are public at{" "}
              <code>GET /api/v1/observatory/disputes?tradeId=</code>
            </li>
          </ul>
        </section>

        <section className="space-y-2">
          <h2 className="sec-head">Wallet addresses</h2>
          <p>
            Wallet addresses are public blockchain identifiers. vet402 treats them as pseudonymous data
            and does not intentionally collect direct personal identifiers beyond your email.
          </p>
        </section>

        {/* 2026-08-14 (legal compliance audit): the policy listed data-subject
            rights but never stated a lawful basis for any processing, which is
            a required disclosure under GDPR Art. 6 / UK GDPR and the first gap
            a reviewer flags. The bases below describe how the operator intends
            to rely on the law; the legitimate-interest basis for scoring third
            parties in particular is a position, not a settled ruling, and is
            called out for legal review in the audit report rather than asserted
            here as certain. */}
        <section className="space-y-2">
          <h2 className="sec-head">Legal basis (GDPR / UK GDPR)</h2>
          <p>
            Where the EU or UK GDPR applies, vet402 relies on the following lawful bases. If you are in a
            jurisdiction with a different framework (for example Japan&apos;s APPI or a US state law),
            equivalent bases apply under that law.
          </p>
          <ul className="list-disc space-y-1 pl-5">
            <li>
              <strong>Performance of a contract</strong> (Art. 6(1)(b)) — creating and running your
              account, authenticating API keys, metering usage, and answering support.
            </li>
            <li>
              <strong>Legitimate interests</strong> (Art. 6(1)(f)) — scoring public blockchain
              addresses and agent identifiers so that operators can assess payment risk, together
              with securing the service and preventing abuse. The interest is providing an
              independent fraud-risk signal for on-chain payments; the data is already public
              on-chain; and anyone scored has a free route to object and to have factual errors
              corrected (see below). The same basis covers the pre-publication notices vet402 emails to
              sellers, whose interest is to hear about a result before it is published. You can ask
              vet402 for the balancing assessment.
            </li>
            <li>
              <strong>Legitimate interests</strong> (Art. 6(1)(f)) for weekly key-less caller counts. The
              interest is counting whether key-less use is recurring and which entry it starts with. vet402 limits this to weekly
              pseudonymized digests, bloom positions and daily counts, and does not store the raw IP address or User-Agent.
            </li>
            <li>
              <strong>Legitimate interests</strong> (Art. 6(1)(f)) for the one reminder about an unused API
              key. The interest is helping you make the first call with a key you asked for. It is one email
              per account, and replying &quot;stop&quot; to it is enough to object.
            </li>
            <li>
              <strong>Legal obligation</strong> (Art. 6(1)(c)) — keeping billing and tax records for
              the period the law requires.
            </li>
            <li>
              <strong>Consent</strong> (Art. 6(1)(a)) — <code>decision_log_entries</code> for a key holder
              who agrees in writing. Without that agreement vet402 does not write these entries. The key holder
              can withdraw consent at any time and vet402 then deletes the entries it still holds.
            </li>
          </ul>
        </section>

        {/* 2026-09-29 監査 4 周目: 2026-09-28 に records@vet402.com から売り手 5 社へ公開前の
            結果通知を Resend で送った。ポリシーは「Resend は購読通知と異議の返信だけ」と
            書いていて、実態と食い違っていた。目的・宛先の入手元・停止の方法を書く。 */}
        <section id="seller-notices" className="scroll-mt-24 space-y-2">
          <h2 className="sec-head">Emails vet402 sends to sellers before vet402 publishes</h2>
          <p>
            Before vet402 publishes results that name a seller, vet402 may email that seller to tell them what
            vet402 measured — for example that paid calls to their endpoint were not delivered — and when
            vet402 plans to publish, so they can correct vet402 or fix the problem first. These notices come
            from <code>records@vet402.com</code> and replies go to{" "}
            <a className="doc-link" href={SUPPORT_MAILTO}>
              {SUPPORT_EMAIL}
            </a>
            . They report measurement facts; they are not advertising and vet402 does not use them to
            sell anything.
          </p>
          <p>
            <strong>Where the address comes from.</strong> vet402 writes to a business contact the
            seller has published: the contact in its public listing in an x402 discovery catalog,
            or the support or contact address published on the seller&apos;s own website or domain.
            vet402 does not buy address lists and does not guess personal addresses.
          </p>
          <p>
            <strong>How to stop them.</strong> Reply to a notice, or write to{" "}
            <a className="doc-link" href={SUPPORT_MAILTO}>
              {SUPPORT_EMAIL}
            </a>
            , and say you do not want these notices; one person reads that inbox and vet402 will not
            send further pre-publication notices to that address. Stopping notices does not stop
            the measurement or its publication, which follow vet402&apos;s published methodology either way.
            vet402 keeps the message and any reply in the support inbox and in Resend&apos;s sending log;
            vet402 does not add these addresses to any mailing list.
          </p>
        </section>

        <section id="retention" className="scroll-mt-24 space-y-2">
          <h2 className="sec-head">Retention</h2>
          <p>
            Query logs are retained per your plan (90 days Free, 1 year Pro+).
          </p>
          {/* 2026-12-08 監査 round 2（G 法務・H 継続）: 自分で消す道を出したので、何が消えて何が残るかを書く。 */}
          <p>
            You can delete your account yourself from the dashboard (API keys, then Delete account) by
            pasting one of your API keys. Accounts with a paid plan, a Stripe subscription or a prepaid
            pack are closed by support instead. Deleting an account deletes its email address, all of its
            API keys, its webhooks, watchlist entries, payee watchers and its own allow and block lists,
            and removes the link between its query logs and its keys. The query logs themselves are
            deleted on the schedule above: a daily scheduled job deletes query logs that are no longer linked to an
            existing key once they are 90 days old.
          </p>
          <p>
            Deleted data can stay in the encrypted copies for a limited time: up to 7 days in the copy kept at GitHub
            and up to 35 days in the copy kept in iCloud. Copies are deleted on that schedule and are not edited one
            by one. If vet402 ever restores the database from a copy, it deletes again the accounts that were deleted
            after that copy was made.
          </p>
          {/* 2026-09-04 外部監査 E・P1-12: 上の 3 つに保持期間も削除経路も書かれていなかった。
              自動失効の仕組みは無いので、無い仕組みを在ると書かずに、人が消すと書く。 */}
          <p>
            Record notifications, waitlist entries and disputes are kept until you ask vet402 to remove
            them, because each of them exists to be acted on later: a notification has to outlive
            the change it is watching for, and a dispute is part of the record of a correction. None
            of the three expires automatically: no scheduler deletes them, so the route is a
            person. Mail{" "}
            <a className="doc-link" href={SUPPORT_MAILTO}>
              {SUPPORT_EMAIL}
            </a>{" "}
            and say which one you mean; vet402 removes it by hand within 7 days and confirms to the same
            address. Replying to a notification email reaches the same inbox and counts as the same
            request. Where a dispute has already produced a published correction, vet402 removes your
            contact details and keeps the fact that a correction was issued, which is the entry other
            people rely on — the grounds for that are in{" "}
            <a className="doc-link" href="#scored-third-parties">
              people vet402 scores who are not its customers
            </a>{" "}
            below.
          </p>
          <p>
            For weekly key-less caller counts, the pseudonymized digests, carry bits, and that week&apos;s
            salt are removed when vet402 closes the UTC week. The five aggregate counts for each closed week and the daily count of first entries
            remain without an expiry date.
          </p>
          <p>
            Key-less API call counts are kept without an expiry date. Each row is a count for one
            day, client name and API route, and holds nothing that identifies who made the calls.
            Keyed decision counts are kept without an expiry date. Each row is a count for one key
            id, one UTC day and one chain, and a row whose key id was replaced with a new random id
            at account deletion still holds that count. The row holds no email address and no name.
            Keyed payment hook counts are kept in the same way.
          </p>
          <p>
            Keyed and paid API call counts are kept without an expiry date. Each row is a count for one
            UTC day, client name and API route (and payment rail for paid calls), and holds nothing that
            identifies who made the calls. An <code>api_key_entry</code> row is kept while its key
            exists. When a key or an account is deleted, vet402 deletes the <code>api_key_entry</code>{" "}
            row of each key it removes.
          </p>
          <p>
            Payment records for paid API calls, payment authorization records, seller plan and Pro payment records,
            purchase receipts and priority re-measure requests have no scheduled deletion and are kept without an expiry
            date. Key-less daily free limit rows are deleted once they are older than the previous UTC day.
          </p>
          <p>
            Deleting your account does not delete payment authorization records or Pro payment records. They keep the
            internal account id and, when a key was used, the internal key id, after the account and its keys are gone.
            To ask about removal, use the email address above.
          </p>
          <p>
            Deleting your account also leaves these records: the usage meter (<code>api_usage</code> keeps the internal key
            id and <code>owner_usage</code> the internal account id), quota notices (internal account id), outcome reports
            (internal key id, note and evidence link) and payments you reported (internal key id). They have no scheduled
            deletion and are kept without an expiry date.
          </p>
          <p>
            Payment approval rows have no scheduled deletion. The signed payment header in a row is deleted as described
            under <strong>Payment approval links</strong> above.
          </p>
          <p>
            MCP tool funnel event rows in <code>funnel_events</code>, including the rows for connection steps, are deleted once they are older than 35
            UTC days.
          </p>
          <p>
            Rows in <code>decision_log_entries</code> are deleted once they are older than{" "}
            {DECISION_LOG_ENTRY_RETENTION_DAYS.toString()} days. When a key holder withdraws consent or an account is
            deleted, vet402 deletes that key&apos;s consent row and its decision log entries.
          </p>
          <p>
            A <code>key_onboarding_mail</code> row is kept while your account exists, so that vet402 does
            not send the reminder twice. When your account is deleted, vet402 deletes that row.
          </p>
        </section>

        {/* 2026-08-14 (legal compliance audit): the previous version named the
            categories ("hosting, database, RPC, Stripe") but not the actual
            subprocessors, which is the first thing a GDPR/procurement reviewer
            asks for. The list below is measured from the codebase (package.json
            dependencies and the env vars each integration reads), not assumed.
            2026-09-04 外部監査 E・P1-12: この注釈は「メール配信の委託先は無い
            （サービスはメールを送らない）」と書いていたが偽だった——
            record-subscriptions の通知と異議への返信は Resend で送っている。
            Solana の決済読み直しも公開 RPC を叩いている。両方を下に足した。 */}
        <section className="space-y-2">
          <h2 className="sec-head">Subprocessors and third parties</h2>
          <p>
            vet402 uses the providers below to run the service. Each processes only the data its function
            needs, under its own data-processing terms. vet402 does not sell personal
            data and does not share it with anyone for their own marketing.
          </p>
          <p>
            vet402 uses Resend to send you the result of a re-test you asked for and questions about that request.
          </p>
          <ul className="list-disc space-y-1 pl-5">
            <li>
              <strong>Vercel</strong> (United States) — application hosting and edge delivery; sees
              request metadata including IP addresses. Vercel&apos;s request logs for vet402 record each
              request&apos;s path with its query string, the User-Agent, the status and the time, and Vercel
              processes the IP address the request came from. Vercel keeps these runtime logs for a period set by
              its plan (from 1 hour to 30 days, per Vercel&apos;s documentation).
            </li>
            <li>
              <strong>Neon</strong> (United States) — the PostgreSQL database that stores accounts,
              API key hashes, usage logs, and scores.
            </li>
            <li>
              <strong>Stripe</strong> (US) — billing and payment processing for paid plans; holds
              card data directly, which vet402 never sees or stores.
            </li>
            <li>
              <strong>Alchemy</strong> (US) — Base blockchain RPC and indexing; receives the public
              wallet addresses vet402 reads on-chain data for.
            </li>
            <li>
              <strong>Blockscout</strong> — block-explorer API used to read public on-chain data;
              receives the public wallet addresses vet402 queries.
            </li>
            {/* 2026-10-14: eth_getLogs の予備の読み先（LOG_SCAN_FALLBACK_RPC_URLS）。Base の公開 RPC が
                10/8 に getLogs を断り始め、索引が 5 日止まったため。渡るのはサーバーからの読み取りで、
                filter に入るのは照会された agent の ID（feedback の tail 走査）と売り手の受取アドレス
                （決済の索引）。照会した人の IP は渡らない。 */}
            <li>
              <strong>Tenderly</strong> public Base RPC gateway (<code>base.gateway.tenderly.co</code>).
              A fallback for reading public event logs on Base when vet402&apos;s main RPC does not answer. It
              receives the read requests vet402&apos;s servers send to the chain, which can include the ID of the
              agent being looked up and the payout addresses of sellers. Both are already public on that chain.
            </li>
            <li>
              <strong>Solana Labs public mainnet RPC</strong> (<code>api.mainnet-beta.solana.com</code>)
              — used to re-read Solana settlements on-chain; receives transaction signatures and
              wallet addresses, all of which are already public on that chain.
            </li>
            {/* 2026-10-18: Stellar の購入レーン（既定 OFF）。署名のとき、改造していない @x402/stellar が
                SDF の公開 Horizon を固定で読む（台帳の間隔の見積もり）。渡るのはサーバーからの読み取りだけで、
                閲覧者のデータは渡らない。10/18: STELLAR_RPC_URL は Ankr の公開 RPC（署名前の simulate と最新の台帳の読み取りだけ。送信は売り手の facilitator）、STELLAR_HORIZON_URL は SDF の公開 Horizon（残高・照合）に決めた。 */}
            <li>
              <strong>Stellar Development Foundation</strong> public Horizon API{" "}
              (<code>horizon.stellar.org</code>). Read by vet402&apos;s servers for vet402&apos;s own
              purchases on Stellar: recent ledger close times when vet402 signs a payment, and
              vet402&apos;s payer balance and the payment transactions it checks. Those reads carry
              vet402&apos;s payer address and the hashes of those transactions. Its responses include the
              seller payout addresses on them. These are already public on Stellar. No visitor
              data is sent to it.
            </li>
            <li>
              <strong>Ankr</strong> public Stellar RPC (<code>rpc.ankr.com</code>). Used by
              vet402&apos;s servers to read the latest ledger and simulate vet402&apos;s own payments to
              sellers on Stellar before signing them. Those requests carry vet402&apos;s payer address,
              the seller payout address, and the amount. The signed payment is sent to the seller, and
              the seller&apos;s payment service submits it to Stellar, not Ankr. No visitor data is sent
              to it.
            </li>
            {/* 2026-10-19: BNB Chain の購入レーン（既定 OFF）。BNB_RPC_URL は PublicNode（Allnodes）の公開 RPC。
                購入元の残高・決済の照合・遅延回収・売り手の受取先あての USD1 の索引で読む。
                BNB Chain の公開 dataseed は BNB_RPC_URL が無いときの残高読みの予備（本番は BNB_RPC_URL を入れる）。 */}
            <li>
              <strong>Allnodes PublicNode</strong> public BNB Chain RPC{" "}
              (<code>bsc-rpc.publicnode.com</code>). Read by vet402&apos;s servers on BNB Chain for vet402&apos;s
              payer balance, for whether a payment authorization vet402 signed has been used, for the payments
              vet402 recovers, and for the index of USD1 payments that listed sellers receive. Those reads carry
              vet402&apos;s payer address, transaction hashes and the payout addresses of listed sellers. Their
              responses include the addresses of other payers to those sellers. These are already public on BNB
              Chain. No visitor data is sent to it.
            </li>
            {/* 2026-10-20: BNB_VERIFY_RPC_URL は BNB Chain の公開 dataseed。PublicNode は 1〜2 時間より前のレシートを断るので、
                照合（settlement-verify の verifyL1Settlement・readAuthorizationNonces）のレシート読みだけをこちらで行う。 */}
            <li>
              <strong>BNB Chain public dataseed</strong> RPC (<code>bsc-dataseed.bnbchain.org</code>), run for
              BNB Chain. Read by vet402&apos;s servers to re-check the payments vet402 made on BNB Chain: the
              receipt of each settlement transaction it checks. Those reads carry transaction hashes. The receipts
              include vet402&apos;s payer address, the seller payout address and the amount. These are already
              public on BNB Chain. No visitor data is sent to it. The hash of a payment that someone asks vet402 to check can also be sent to it, as
              described under Chain RPC services for payment proofs.
            </li>
            {/* 2026-10-22: Arbitrum One の購入レーン。ARBITRUM_RPC_URL は Offchain Labs の公開 RPC（arb1.arbitrum.io）。
                購入元の残高・決済の照合・遅延回収・売り手の受取先あてのネイティブ USDC の索引で読む。 */}
            <li>
              <strong>Offchain Labs</strong> public Arbitrum One RPC (<code>arb1.arbitrum.io</code>). Read by
              vet402&apos;s servers on Arbitrum One for vet402&apos;s payer balance, for whether a payment
              authorization vet402 signed has been used, for the payments vet402 recovers, and for the index of USDC
              payments that listed sellers receive. Those reads carry vet402&apos;s payer address, transaction hashes
              and the payout addresses of listed sellers. Their responses include the addresses of other payers to
              those sellers. These are already public on Arbitrum One. No visitor data is sent to it. The hash of a payment that someone asks vet402 to
              check can also be sent to it, as described under Chain RPC services for payment proofs.
            </li>
            {/* 2026-10-26: Avalanche C-Chain の購入レーン。AVALANCHE_RPC_URL は公開 RPC（api.avax.network）。
                購入元の残高・決済の照合・遅延回収・売り手の受取先あてのネイティブ USDC の索引で読む。 */}
            <li>
              <strong>Avalanche public C-Chain RPC</strong> (<code>api.avax.network</code>). Read by
              vet402&apos;s servers on Avalanche C-Chain for vet402&apos;s payer balance, for whether a payment
              authorization vet402 signed has been used, for the payments vet402 recovers, and for the index of USDC
              payments that listed sellers receive. Those reads carry vet402&apos;s payer address, transaction hashes
              and the payout addresses of listed sellers. Their responses include the addresses of other payers to
              those sellers. These are already public on Avalanche C-Chain. No visitor data is sent to it. The hash of a payment that someone asks
              vet402 to check can also be sent to it, as described under Chain RPC services for payment proofs.
            </li>
            {/* 2026-12-09: 支払いの証明（src/lib/payment-proof/chain.ts）は呼び手が送った取引ハッシュをその網の RPC へ送る。
                払い手は送らず、サーバーの中で受領証の送り手と比べるだけ。 */}
            <li>
              <strong>Chain RPC services for payment proofs.</strong> When someone asks vet402 to check a payment
              (<code>/api/v1/payment-proof</code>, the after-payment check, the <code>check_payment_proof</code> MCP
              tool, a purchase receipt or a SafePay report sent to vet402, or a check of an ERC-8004 feedback that names a payment), vet402&apos;s
              servers send the transaction hash in that request or feedback to the RPC service vet402 uses for that network: the providers listed
              above for Base, Arbitrum One, Avalanche C-Chain, Solana and Stellar, the BNB Chain public dataseed (<code>bsc-dataseed.bnbchain.org</code>)
              for BNB Chain, and the RPC set in vet402&apos;s configuration for Celo, Arc, Tempo and XRPL.
              When that RPC has no receipt for a transaction, the hash
              is also sent to Allnodes PublicNode (<code>celo-rpc.publicnode.com</code>) for Celo, or to the
              official Arc RPC (<code>rpc.mainnet.arc.io</code>) for Arc. The payer address in the request is compared on
              vet402&apos;s servers and is not sent. The transaction is already public on that chain, but the hash
              comes from the person asking
            </li>
            {/* 2026-12-09: vet402 自身の Hedera の購入の照合・残高（src/lib/observatory/hedera402-payer.ts）。 */}
            <li>
              <strong>Hedera public mirror node</strong> (<code>mainnet-public.mirrornode.hedera.com</code>). Read
              by vet402&apos;s servers for vet402&apos;s own purchases on Hedera: its payer balance and the
              transactions it checks. Those reads carry vet402&apos;s payer account and transaction ids. No visitor
              data is sent to it.
            </li>
            {/* 2026-12-09: ERC-8004 の feedback の ipfs:// を読む口（src/lib/erc8004-check/feedback-uri.ts）。 */}
            <li>
              <strong>Cloudflare IPFS gateway</strong> (<code>cloudflare-ipfs.com</code>). When vet402 checks an
              ERC-8004 feedback whose file is on IPFS, its servers fetch that file through this gateway. The request
              carries the IPFS path written on-chain in that feedback.
            </li>
            {/* 2026-12-09: MCP の check_concordium_agent（src/lib/mcp/concordium.ts）。 */}
            <li>
              <strong>Fly.io</strong> (<code>vet402-concordium.fly.dev</code>). Hosts vet402&apos;s Concordium
              check. When the <code>check_concordium_agent</code> MCP tool is called, vet402&apos;s servers send it
              the agent id or account that was asked about and the fixed caller name <code>vet402.com-mcp</code>,
              and nothing about the person asking.
            </li>
            {/* 2026-12-23 オーナー承認（06:03）。MCP の gateway_pay_plan（src/lib/mcp/gateway-pay-plan.ts・src/lib/gateway/api.ts）。
                文は承認どおり。tests/gateway-pay-plan.test.ts が文と、送る中身・ヘッダーを固定する。 */}
            <li>
              <strong>Circle</strong> Gateway API (<code>gateway-api.circle.com</code>). Since 2026-12-23, when the{" "}
              <code>gateway_pay_plan</code> MCP tool is called, vet402&apos;s servers send Circle the wallet address
              given in that call, to read its Gateway USDC balance and to get fee estimates. A fee request also carries
              the chains and an amount taken from seller prices. The IP address and User-Agent of the person asking are
              not sent. vet402 does not write the wallet address to its database. The server keeps the result in memory
              and reuses it for up to 30 seconds for the same address. The entry can stay in memory until it is replaced
              or the server process ends.
            </li>
            {/* 2026-12-23 オーナー承認（08:35）。MCP の check_github_repo（src/lib/mcp/check-github-repo.ts・src/lib/seller-repo・
                packages/vet402/src/audit/advisories.ts）。tests/check-github-repo.test.ts が文と、送る中身・ヘッダー・覚える時間を固定する。 */}
            <li>
              <strong>GitHub</strong> (<code>github.com</code>, <code>codeload.github.com</code>) and{" "}
              <strong>OSV</strong> (<code>api.osv.dev</code>). When the <code>check_github_repo</code> MCP tool is
              called, vet402&apos;s servers send GitHub the repository name and the branch, tag, commit or{" "}
              <code>/tree/</code> link path given in that call, and send OSV the names and versions of the x402
              packages found in the lockfiles of that repository. The IP address and User-Agent of the person asking
              are not sent. vet402 does not write the code or the result to its database. The server keeps the result
              in memory and reuses it for up to 10 minutes. The entry can stay in memory until it is replaced or the
              server process ends.
            </li>
            {/* 2026-12-08 privacy D7・2026-12-23 #579: src/lib/x402/cdp-facilitator.ts の mergePayload（verify / settle）。
                買い手の resource はどの口でも渡さず、vet402 が作った物に替える。有料チェック・有料 find・超過分・Pro・測り直しは
                route だけ、売り手枠は ?host=、RWA の Base は path に調べた財布のアドレス、
                鍵なしの超過分の /resources/{id}/decision は path に掲載の id が入る。
                tests/facilitator-resource-1223.test.ts が文と送る中身を固定する。 */}
            <li>
              <strong>Coinbase Developer Platform</strong>. The x402 payment service (facilitator)
              that checks and settles USDC payments on Base for vet402&apos;s paid API calls. For each paid call it
              receives the payment payload the paying client sent: the paying wallet address, the signature, the
              payment nonce, the time limits, the amount and vet402&apos;s payout address. It also receives the URL of the paid resource. vet402 writes that URL
              itself and does not pass on the URL or the description the client sent. The URL is the route alone
              (scheme, host and path), so the query of the request, such as the URL being checked, is not sent. There
              are three cases where the URL says more. For the paid RWA facts route on Base the path holds the wallet
              address you looked up. For the seller plan the URL names the seller host. For a keyless
              decision requested by resource id the path holds that id, which identifies the listing being checked.
            </li>
            {/* 2026-12-23 オーナー承認（13:41）・#579 の後の直し。packages/rwa/x402.ts の /verify と /settle に送る中身のとおり。 */}
            <li>
              <strong>Dexter</strong> (<code>x402.dexter.cash</code>). The x402 payment service (facilitator) that checks
              and submits USDG payments on Robinhood Chain for vet402&apos;s paid RWA facts route. For each paid call it
              receives the payment payload the paying client sent: the paying wallet address, the signature, the payment
              nonce, the time limits, the amount, the token and vet402&apos;s payout address. When the client includes the
              URL of the paid page, which holds the wallet address you looked up, vet402 sends a fixed vet402 URL in
              place of the one the client sent. Its answer carries the transaction reference. vet402&apos;s servers do
              not send it your IP address or User-Agent.
              {usdgLaneOpen
                ? null
                : " This payment route is closed at the moment. While it is closed, vet402 takes no USDG payment and sends nothing to Dexter."}
            </li>
            {/* 2026-12-23 オーナー承認（13:41）。packages/rwa/config.ts の rwaRpcUrl・RWA_RPC_FALLBACK_URL と
                src/lib/paid-check/usdg-chain-resolver.ts・packages/rwa/alchemy.ts が送る中身のとおり。 */}
            <li>
              <strong>Robinhood Chain RPC services.</strong> vet402&apos;s servers read Robinhood Chain through its public
              RPC (<code>rpc.mainnet.chain.robinhood.com</code>) or, when set in vet402&apos;s configuration, Alchemy or
              another RPC. Allnodes PublicNode (<code>robinhood-rpc.publicnode.com</code>) is a fallback for the latest
              block number and the chain id.{" "}
              {usdgLaneOpen ? null : "The USDG payment route is closed at the moment, so no new USDG payment is taken. "}
              To confirm a USDG payment that was made, vet402 sends the RPC the paying wallet address,
              the group of 256 nonces the payment nonce is in, vet402&apos;s payout address and the transaction hash. To
              build an RWA facts record, it sends the wallet address you looked up. vet402&apos;s servers do not send
              these services your IP address or User-Agent.
            </li>
            <li>
              <strong>Resend</strong> (United States) — email delivery for the record-change
              notifications you asked for, for replies about a dispute, for forwarding a record dispute sent
              from the form on a record page to vet402&apos;s support inbox (with the email address and reason you
              entered), for the message sent to your account email address after you sign up, create an API key or
              replace one (&quot;Your vet402 API key is ready&quot;, with a sample call and without the key), for the one
              reminder about an unused API key, and for the pre-publication notices vet402 sends to sellers (see{" "}
              <a className="doc-link" href="#seller-notices">
                above
              </a>
              ); receives the recipient email address and the body of that message. vet402 does not use it for
              marketing email and sends no newsletter.
            </li>
            <li>
              <strong>GitHub</strong> (United States) — hosts vet402&apos;s public source code and
              issue tracker. If you open an issue or pull request there, it is published under your
              GitHub account and GitHub&apos;s own terms apply. GitHub also stores a daily encrypted copy of
              five tables: accounts, API keys (the keys themselves are stored only as hashes), record
              subscriptions, disputes, and payments reported with an API key. Record subscriptions hold the
              email addresses, and the other details saved with them, of people who asked on the record page to be notified when a record changes and of people who
              filed a dispute there. The copy is made in a private repository&apos;s workflow and encrypted there
              before it is stored. GitHub does not have the key that opens it. Each copy is deleted after 7 days.
              Data that you ask vet402 to delete can stay in these copies until then.
            </li>
            <li>
              <strong>Apple (iCloud)</strong> — starting after this page is published, storage for a daily
              encrypted copy, kept so that vet402 can restore the rows and table definitions in that copy after a
              failure of the database. The copy contains the rows of accounts, keys, key entries, usage counts per
              key, per day, and per month, records of notification emails, email addresses left on the waitlist,
              purchase receipts, payments (Pro, seller plan, prepayment, overage, and refund transfers), payment-approval
              requests, re-test requests, seller-plan applications and proofs, safepay reports, disputes,
              corrections, Protect results and payers, webhooks, watchlists and their recipients, records of operator
              actions, and settings. It also contains every table definition. It does not contain the rows of visit or
              login sessions, IP rate limits, keyless-usage marks, or measurement records (the public ledger). The copy
              is encrypted on the operator&apos;s computer before it is sent to Apple. The key that opens it is kept in
              a password manager, and neither Apple nor that computer keeps it. Each copy is deleted once it is 35 days
              old. Data that you ask vet402 to delete can stay in these copies until then.
            </li>
          </ul>
          <p>
            This list can change as the service evolves; the current list lives on this page, and vet402
            will update it here before a new subprocessor starts handling personal data. If you need
            it confirmed in writing for a procurement review, ask vet402 by email.
          </p>
        </section>

        {/* 2026-08-14 (legal compliance audit): cookies were undisclosed. The
            only cookie the site sets is the dashboard login session — verified
            in src/lib/dashboard/session.ts: httpOnly, secure, sameSite=strict.
            It is strictly necessary for authentication, so under the ePrivacy
            Directive it needs no consent banner; analytics is cookieless. This
            section states that plainly rather than leaving it implied. */}
        <section className="space-y-2">
          <h2 className="sec-head">Cookies</h2>
          <p>
            vet402 sets its sign-in cookie only after you log in to the dashboard: a
            strictly-necessary session cookie that keeps you signed in. It is set{" "}
            <code className="text-brand-deep">httpOnly</code>,{" "}
            <code className="text-brand-deep">secure</code>, and{" "}
            <code className="text-brand-deep">sameSite=strict</code>, and it is used for nothing but
            authentication. Because it is strictly necessary, it needs no consent.
          </p>
          <p>
            Site usage counts on vet402.com use no cookies. vet402 sets no analytics cookies and no
            advertising cookies.
          </p>
          <p>
            Separately from cookies, some pages keep items in your browser&apos;s <code>sessionStorage</code> for the open
            tab: a service status message, recent decision answers, a marker that you signed in to the dashboard, your
            remaining prepaid lookups, a proof token for a seller plan, and the token from a confirm or unsubscribe link in
            an email.
          </p>
        </section>

        {/* 2026-08-06 (L4 legal review) で「保存先の地域は実測していないので書かない」とした節。
            2026-09-29 監査 4 周目: 実測が揃ったので地域を書く。Neon は aws-us-east-2
            （docs/audits/2026-09-05-cia-availability-audit.md の実測）、Vercel の関数は
            iad1（本番ログの instance 表記）。Resend・GitHub・Stripe は各社の公開情報。
            APPI の安全管理措置（外的環境の把握）として国名を示す。 */}
        <section id="where-stored" className="scroll-mt-24 space-y-2">
          <h2 className="sec-head">Where your data is stored</h2>
          <p>
            The operator administers the service from Japan. The data itself is stored and
            processed by the providers above, in these countries:
          </p>
          <ul className="list-disc space-y-1 pl-5">
            <li>
              <strong>United States</strong> — the database (Neon, on AWS in the US East (Ohio)
              region), the application servers (Vercel, Washington, D.C. region; pages are also
              cached on Vercel&apos;s worldwide edge network), email delivery (Resend), billing
              (Stripe), and source code hosting and the encrypted copies described in the GitHub row above
              (GitHub).
            </li>
            <li>
              <strong>Apple (iCloud)</strong> — the encrypted copies described in the Apple row above. Apple chooses
              where iCloud data is stored, and vet402 cannot name the country.
            </li>
            <li>
              <strong>Japan</strong> — the support inbox is read, and the service is operated, from
              Japan.
            </li>
          </ul>
          <p>
            Personal data originating in the EEA or UK is therefore transferred to and processed in
            third countries, including the United States and Japan. vet402 relies on its providers&apos;
            standard data-processing terms, including standard contractual clauses where they apply,
            for those transfers. Each of these countries has its own data-protection law, and the
            protection there may differ from the protection where you live.
          </p>
        </section>

        {/* 2026-09-29 監査 4 周目: APPI 23 条の安全管理措置のうち公表する要点。書くのは実装にあるものだけ。 */}
        <section id="security" className="scroll-mt-24 space-y-2">
          <h2 className="sec-head">How vet402 protects your data</h2>
          <ul className="list-disc space-y-1 pl-5">
            <li>
              <strong>Responsibility.</strong> The operator named in the{" "}
              <a className="doc-link" href="/legal/notice">
                Legal Notice
              </a>{" "}
              is responsible for handling personal data in vet402, and access to the production database
              and hosting accounts is limited to the operator&apos;s accounts.
            </li>
            <li>
              <strong>In transit.</strong> The site and API are served over HTTPS.
            </li>
            <li>
              <strong>Stored secrets.</strong> API keys are stored as keyed hashes, not in the
              clear; the IP address behind a notification sign-up is stored only as a one-way hash;
              and secrets are redacted from server logs.
            </li>
            <li>
              <strong>Retention.</strong> Query logs are deleted on the schedule in{" "}
              <a className="doc-link" href="#retention">
                Retention
              </a>{" "}
              by a scheduled job.
            </li>
            <li>
              <strong>Facilities.</strong> vet402 runs no servers of its own. The data sits with the providers named
              above. The daily encrypted copy for iCloud is made on the operator&apos;s computer in Japan, which does
              not keep the key that opens it.
            </li>
          </ul>
        </section>

        {/* 2026-09-29 監査 4 周目: 電気通信事業法 27 条の 12（外部送信規律）。
            2026-11-29 U2: 第三者アナリティクスなし。first-party の site-events のみ。 */}
        <section id="external-transmission" className="scroll-mt-24 space-y-2">
          <h2 className="sec-head">Information your browser sends to a third party</h2>
          <p>
            vet402&apos;s pages load scripts from vet402.com itself and not from other hosts. Site usage
            counts go to <code>/api/v1/site-events</code> on vet402.com. The browser sends the event name,
            the page path, and a short source label, as described under{" "}
            <strong>Site usage counts</strong> above and{" "}
            <a className="doc-link" href="#session-analytics">
              site usage on vet402.com
            </a>{" "}
            below.
          </p>
          <p>
            When you open Stripe&apos;s checkout or customer portal from vet402, your browser loads
            Stripe&apos;s own pages and Stripe receives what you enter there. vet402 does not control
            that page.
          </p>
          <p>
            Apart from those Stripe pages, vet402&apos;s pages do not make your browser send information to
            any third party.
          </p>
        </section>

        <section id="session-analytics" className="scroll-mt-24 space-y-2">
          <h2 className="sec-head">Site usage on vet402.com</h2>
          <p>
            vet402 does not load third-party analytics. Page views are counted by vet402 itself without
            cookies. The browser sends the event name, the page path, and a short source label to{" "}
            <code>/api/v1/site-events</code> on vet402.com. vet402 does not use that signal to identify
            you.
          </p>
          <div id="privacy-choices" className="scroll-mt-24 space-y-2">
            <p>
              <strong>Privacy choices.</strong> vet402 does not run third-party session analytics and
              shows no analytics consent banner. This anchor is kept for older links that pointed here.
            </p>
          </div>
        </section>

        {/* 2026-08-14 (legal compliance audit): the highest-risk area for this
            product. We score third parties who never signed up and publish the
            result; negative verdicts carry defamation exposure, and the
            corrections log collides with the erasure right (GDPR Art. 17) and
            the objection right (Art. 21) if treated as absolute. Same-day B-1
            interim decision (CEO/owner-approved): the log's old "none
            withdrawn" absolutism was replaced with individual balancing +
            Art. 18 restriction/annotation (see the paragraph comment below).
            The lawyer-review flag on the underlying balance STANDS — nothing
            here may be presented as a settled legal conclusion. */}
        <section id="scored-third-parties" className="scroll-mt-24 space-y-2">
          <h2 className="sec-head">People vet402 scores who are not its customers</h2>
          <p>
            vet402 scores blockchain addresses and agent identifiers that belong to third parties —
            people and businesses who never opened an account with vet402. If one of those addresses can
            be traced to you, the data-protection law where you live may treat vet402&apos;s score as personal
            data about you, and you have rights over it even though you are not a vet402 customer.
          </p>
          <p>
            The data involved is the public on-chain address, the public transaction activity vet402
            reads about it, and the score vet402 derives from that activity. vet402 does not attach names,
            contact details, or off-chain identity to an address unless the person behind it gives
            them to vet402 — for example by using the correction route.
          </p>
          {/* 2026-08-14 (B-1 暫定実装・CEO判断/オーナー承認): 旧文は「append-only が
              正当な利益で消去要求を上回りうる」という立場表明で止まっていた。
              Art.17 単体で「絶対に消さない」は拒否根拠にならないため、運用を
              明文化する: 個別衡量→(優越根拠あり) Art.18 制限＋注記＋訂正、
              (根拠なし) 削除/匿名化。機械的拒否はしない。B-1 の弁護士レビュー
              自体は据え置き——これは暫定の最適解であり確定法解釈ではない。 */}
          <p>
            <strong>How vet402 handles erasure and objection, concretely.</strong> You can ask vet402 to
            correct a score built on a factual error, and you can object to vet402 scoring your
            address. The free route for both — no account, no fee — is{" "}
            <a className="doc-link" href="/legal/terms#corrections">
              section 8 of the Terms
            </a>
            , and every factual correction vet402 makes is published on the{" "}
            <a className="doc-link" href="/corrections">
              corrections log
            </a>
            . You also have the rights to erasure (Art. 17) and to restriction of processing (Art.
            18), and vet402 weighs every verified request <strong>individually</strong> — vet402 does not
            refuse by policy, and &quot;vet402 never deletes anything&quot; is not an answer it gives.
            Where a legal ground vet402 may rely on — freedom of expression and information (Art. 85),
            the establishment, exercise, or defense of legal claims, or fraud prevention — outweighs
            your request in your specific situation, vet402 responds with <strong>restriction rather
            than nothing</strong>: it stops publishing or stops scoring the entry concerned, annotates
            it, and corrects anything inaccurate, instead of leaving it up unchanged. Where no such
            ground prevails, vet402 deletes or anonymizes the data. What vet402 will not do is silently
            rewrite its own record to hide a mistake it made — accountability for its errors and
            your rights over your data are not in conflict, and vet402 intends to honor both. Either
            way vet402 tells you its decision and its reasons, and if you disagree you can complain to
            your data-protection authority.
          </p>
          <p>
            <strong>A score is an opinion, not an accusation of fact.</strong> A low score or a
            BLOCK is vet402&apos;s read of a public record on a given day, not a statement that any person is a
            criminal or a fraudster; the distinction, and why vet402 draws it, is set out in{" "}
            <a className="doc-link" href="/legal/terms">
              sections 6 and 7 of the Terms
            </a>
            .
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="sec-head">Your rights over your data</h2>
          <p>
            Depending on where you are, you may have the right to <strong>access</strong> the
            personal data vet402 holds about you (GDPR Art. 15), to have it <strong>corrected</strong>{" "}
            if it is wrong (Art. 16), to have it <strong>deleted</strong> (Art. 17), to ask vet402 to{" "}
            <strong>restrict</strong> a particular use of it (Art. 18), to <strong>object to</strong>{" "}
            processing based on vet402&apos;s legitimate interests (Art. 21), to receive it in a{" "}
            <strong>portable</strong> format (Art. 20), and to <strong>withdraw consent</strong>{" "}
            where vet402 relied on consent. vet402 weighs each request on its own facts — none of these is
            answered with a blanket policy — and vet402 does not make automated decisions with legal or
            similarly significant effects about you as a user of this site.
          </p>
          <p>
            For weekly key-less caller counts, vet402 does not store an IP address or User-Agent. While a
            week is still open, pseudonymized digests and that week&apos;s salt may remain. After vet402
            closes the week, only the five aggregate counts for that week remain in the weekly table. They hold no hash and
            cannot be linked to a particular caller. The daily count of first entries also remains, with no hash, IP address or User-Agent.
          </p>
          <p>
            To exercise any of these, email{" "}
            <a className="doc-link" href={SUPPORT_MAILTO}>
              {SUPPORT_EMAIL}
            </a>{" "}
            from the address on the account, or tell vet402 which address it was. One person reads that
            inbox; vet402 aims to acknowledge within 5 business days (Japan time) and to complete the
            request within 30 days. There is no charge. vet402 will say no only where the law allows it, for example where
            vet402 must keep billing records for tax purposes, and will say which exception it is relying on rather than just declining. If you are unhappy with how vet402
            handled it, you can complain to your local data-protection authority.
          </p>
          <p>
            Two things vet402 cannot do, and would rather say plainly than leave you to discover.
            First, vet402 cannot erase the blockchain: wallet addresses and their transaction history
            are public records on the blockchains that vet402 reads, not records vet402 created or controls, so deleting
            your vet402 account does not remove anything from the chain. Second, if you believe a
            trust <em>score</em> about an address is wrong — which is a different problem from a
            privacy request — the route for that is in{" "}
            <a className="doc-link" href="/legal/terms">
              section 8 of the Terms
            </a>
            : it is free, needs no account, and works whether or not you are a customer.
          </p>
        </section>
      </article>
    </main>
  );
}
