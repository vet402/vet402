import type { Metadata } from "next";
import { headers } from "next/headers";
import { SUPPORT_EMAIL, SUPPORT_MAILTO } from "@/lib/support";
import { pageMetadata, breadcrumbJsonLd } from "@/lib/seo";
import { safeJsonLd } from "@/lib/util/json-ld";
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
  const breadcrumb = breadcrumbJsonLd([
    { name: "Home", path: "/" },
    { name: "Privacy Policy", path: "/legal/privacy" },
  ]);

  return (
    <main className="rfc-doc px-4 pt-8 pb-4 sm:px-6 md:px-8 md:pt-12">
      <article className="sheet space-y-6 text-[0.84375rem] text-brand">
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
              Revision: <span className="text-signal">November 26, 2026</span>
            </span>
          </div>
          <div className="doc-head-col">
            <span>vet402</span>
            <span>x402 Economy</span>
            <span>November 26, 2026</span>
          </div>
        </div>
        <h1 className="doc-title mt-8">Privacy Policy</h1>
        <div className="rule-double mx-auto mt-6 w-full max-w-[34ch]" />
        <p className="doc-note text-center">Last updated: November 26, 2026</p>

        {/* 2026-09-29 監査 4 周目: GDPR 13 条 1 項 (a) の管理者の身元と連絡先を明記。 */}
        <section className="space-y-2">
          <h2 className="sec-head">Who is responsible for your data</h2>
          <p>
            The controller of the personal data described here — the business that decides why and
            how it is processed — is KIZUNA Creation, a sole proprietorship established in Japan,
            which operates vet402. Contact the controller at{" "}
            <a className="doc-link" href={SUPPORT_MAILTO}>
              {SUPPORT_EMAIL}
            </a>
            . In Japan, KIZUNA Creation is the business handling personal information under the Act
            on the Protection of Personal Information (APPI).
          </p>
          <p>
            vet402 is operated by KIZUNA Creation. See the{" "}
            <a className="doc-link" href="/legal/notice">
              Legal Notice
            </a>{" "}
            for how operator disclosure works. Privacy questions or deletion requests:{" "}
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
            <li>API usage logs (agent IDs, wallet addresses queried, scores returned)</li>
            <li>Customer whitelist/blacklist entries you configure</li>
            <li>Billing metadata via Stripe (vet402 does not store card numbers)</li>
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
              you entered, which offering you registered interest in, and the free-text note you
              added if you added one
            </li>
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
              requests to the public resolve and decision APIs made without an API key, a count per
              UTC day, client name and API route. Since 2026-10-28 the same table also counts calls to
              the MCP server at https://vet402.com/mcp that are answered with HTTP 200, under the
              routes <code>mcp:initialize</code>, <code>mcp:check_x402_seller</code>,{" "}
              <code>mcp:check_my_x402_endpoint</code> and <code>mcp:find_x402_sellers</code>. The
              client name is one of a short fixed list:{" "}
              <code>vet402-hermes/</code>, <code>vet402-sdk/</code> or <code>vet402-mcp/</code>{" "}
              followed by a version number for the tools vet402 publishes, <code>self-monitor</code> for
              the monitoring tools vet402 runs itself, <code>crawler</code>, <code>site</code> for
              calls made by pages on vet402.com, <code>browser</code>, <code>other</code>, or{" "}
              <code>rate_limited</code> when a key-less call hits the per-IP limit. MCP
              calls can also get <code>cursor</code>, <code>grok-bot</code>, <code>claude</code>,{" "}
              <code>chatgpt</code> or <code>paybox</code>. vet402 reads the User-Agent header, the client
              name an MCP client sends when it connects, and for browsers whether the request came
              from a vet402.com page, only to pick that name. Since 2026-11-26,{" "}
              <code>client_usage_daily_network</code> holds a count per UTC day, client name, API route
              and network when the network is known from the endpoint record. vet402 does not store the User-Agent text, the
              IP address, the URL or query being looked up, or any API key with these counts
            </li>
            <li>
              <strong>Site usage counts</strong> (<code>site_events_daily</code>): when a page on
              vet402.com is opened, or a link, copy button or sign-up step on it is used, a count per
              UTC day, event name, page group (for example <code>/docs/api</code> or{" "}
              <code>/blog/[slug]</code>) and source group (for example <code>google</code>,{" "}
              <code>github</code>, <code>direct</code> or <code>internal</code>, taken from the hostname
              of the page that linked here). The browser reports this to vet402.com itself. vet402 reads
              the User-Agent and origin headers only to skip bots and requests from other sites, and
              stores no IP address, User-Agent text, full URL, query, cookie or identifier with these
              counts, so a count cannot be tied to a person
            </li>
            <li>
              <strong>Weekly key-less caller counts</strong>: for key-less API requests, vet402 uses a
              secret salt that is replaced every week. For each request vet402 computes{" "}
              <code>sha256(salt + IP address + User-Agent)</code> with that week&apos;s salt; the IP address
              and User-Agent are not stored. vet402 keeps the digest, which UTC calendar dates it appeared
              on, and whether bloom-filter positions carried from the prior week mark the caller as active
              the previous week; during the week it writes those positions into the following week&apos;s
              table and does not keep the previous week&apos;s salt. When vet402 closes a UTC week it deletes
              that week&apos;s salt, digests, and carry bits for that week. Only three counts remain: how
              many distinct callers, how many called the key-less API on 2 or more UTC days in the week, and
              how many were marked as also calling the key-less API the previous week; those counts hold no
              hash, IP address, or User-Agent and are kept without an expiry date.
            </li>
            {/* 2026-10-26 Takeshi 承認。レビュー: 公開は持ち主の人数。締まった月だけを、
                翌月 3 日 00:00 UTC 以降の最初の読み取りで固定する。削除すると鍵 id は新しい
                uuid に替わり、relation_snapshot と日ごとの件数は残る。api_usage は課金の記録として残る。 */}
            <li>
              <strong>Keyed decision counts</strong> (<code>decision_usage_daily</code>): for decision
              answers made with an API key, a count per key, per UTC day and per chain of the listing
              looked up. The row holds no email address and no name, and it is kept apart from the
              usage meter for billing. An operator may label a key by hand as <code>self</code>,{" "}
              <code>related</code>, <code>external</code> or <code>prezenti_grantee</code>{" "}
              (<code>api_keys.owner_relation</code>) to tell calls by vet402 and people close to it from
              calls by others. <code>prezenti_grantee</code> is set for an owner matched by hand to a
              public record of a Prezenti grant, such as a post on the Celo Forum. Deleting an account
              replaces the key id on these rows with a new random id, and all rows of that account
              share one new random owner id, so the account still counts as one owner. The relation
              label stored at deletion (<code>relation_snapshot</code>) and the count for each UTC day
              remain. The
              billing count in <code>api_usage</code> keeps the original key id and is kept as a
              billing record.
            </li>
            <li>
              <strong>Public monthly table</strong> (
              <a className="doc-link" href="/usage/monthly">
                /usage/monthly
              </a>
              , <code>/api/v1/usage/monthly</code>): for one chain on the published list, decision
              answers made with a key are summed by relation for a UTC month after that month has
              closed. The first read at or after 00:00 UTC on the 3rd day of the next month stores
              the figures, and later reads return that stored copy. The relations are{" "}
              <code>self</code>, <code>related</code>, <code>external</code>,{" "}
              <code>prezenti_grantee</code>, and unclassified. A
              labeled relation shows the number of owners and the number of calls. A labeled relation
              with fewer than 3 owners shows {"<3"} and leaves the call count out. An unclassified
              relation shows the number of owners and leaves the call count out. Fewer than 3
              unclassified owners shows {"<3"}. This table lists keyed decision answers. Key-less
              call counts by network are kept in <code>client_usage_daily_network</code> and are not
              listed here. The table leaves out the key, the email address, and the name.
            </li>
            <li>
              <strong>Disputes</strong> (<code>disputes</code>): the endpoint the dispute is about,
              the subject and reason you wrote, and the wallet address plus the signed message and
              signature that prove control of it. This table holds no email address; if you write to
              support instead, that correspondence lives in the support inbox
            </li>
            {/* 2026-10-31: Microsoft Clarity。中身は #session-analytics。 */}
            <li>
              <strong>Session analytics</strong> (Microsoft Clarity; details under{" "}
              <a className="doc-link" href="#session-analytics">
                session analytics
              </a>
              ): how pages are used, such as clicks, scrolling and page layout, with page text,
              images and form fields masked (the page address and title are not masked)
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
              interest is counting whether key-less use is recurring. vet402 limits this to weekly
              pseudonymized digests and bloom positions and does not store the raw IP address or User-Agent.
            </li>
            <li>
              <strong>Legal obligation</strong> (Art. 6(1)(c)) — keeping billing and tax records for
              the period the law requires.
            </li>
            {/* 2026-10-31: Microsoft Clarity を入れたので「同意に頼る処理は無い」は偽になる。EEA・UK・スイスの同意を書く。 */}
            <li>
              <strong>Consent</strong> (Art. 6(1)(a)): session analytics with Microsoft Clarity for
              visitors in the EEA, the UK and Switzerland. vet402 asks for it on a banner at the bottom of the page,
              and you can withdraw it at any time (see{" "}
              <a className="doc-link" href="#session-analytics">
                session analytics
              </a>
              ). Site usage counts are kept on vet402.com without cookies or identifiers and need no consent.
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
            Query logs are retained per your plan (90 days Free, 1 year Pro+). You may request
            deletion of your account by contacting support.
          </p>
          {/* 2026-09-04 外部監査 E・P1-12: 上の 3 つに保持期間も削除経路も書かれていなかった。
              自動失効の仕組みは無いので、無い仕組みを在ると書かずに、人が消すと書く。 */}
          <p>
            Record notifications, waitlist entries and disputes are kept until you ask vet402 to remove
            them, because each of them exists to be acted on later: a notification has to outlive
            the change it is watching for, and a dispute is part of the record of a correction. None
            of the three expires automatically — no scheduler deletes them — so the route is a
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
            salt are removed when vet402 closes the UTC week. The three aggregate counts for each closed week
            remain without an expiry date.
          </p>
          <p>
            Key-less API call counts are kept without an expiry date. Each row is a count for one
            day, client name and API route, and holds nothing that identifies who made the calls.
            Keyed decision counts are kept without an expiry date. Each row is a count for one key
            id, one UTC day and one chain, and a row whose key id was replaced with a new random id
            at account deletion still holds that count. The row holds no email address and no name.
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
            data and does not share it with anyone for their own marketing. For Clarity, Microsoft is also an
            independent controller of the data it receives. See{" "}
            <a className="doc-link" href="#session-analytics">
              session analytics
            </a>
            .
          </p>
          <ul className="list-disc space-y-1 pl-5">
            <li>
              <strong>Vercel</strong> (United States) — application hosting and edge delivery; sees
              request metadata including IP addresses.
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
              public on BNB Chain. No visitor data is sent to it.
            </li>
            {/* 2026-10-22: Arbitrum One の購入レーン。ARBITRUM_RPC_URL は Offchain Labs の公開 RPC（arb1.arbitrum.io）。
                購入元の残高・決済の照合・遅延回収・売り手の受取先あてのネイティブ USDC の索引で読む。 */}
            <li>
              <strong>Offchain Labs</strong> public Arbitrum One RPC (<code>arb1.arbitrum.io</code>). Read by
              vet402&apos;s servers on Arbitrum One for vet402&apos;s payer balance, for whether a payment
              authorization vet402 signed has been used, for the payments vet402 recovers, and for the index of USDC
              payments that listed sellers receive. Those reads carry vet402&apos;s payer address, transaction hashes
              and the payout addresses of listed sellers. Their responses include the addresses of other payers to
              those sellers. These are already public on Arbitrum One. No visitor data is sent to it.
            </li>
            {/* 2026-10-26: Avalanche C-Chain の購入レーン。AVALANCHE_RPC_URL は公開 RPC（api.avax.network）。
                購入元の残高・決済の照合・遅延回収・売り手の受取先あてのネイティブ USDC の索引で読む。 */}
            <li>
              <strong>Avalanche public C-Chain RPC</strong> (<code>api.avax.network</code>). Read by
              vet402&apos;s servers on Avalanche C-Chain for vet402&apos;s payer balance, for whether a payment
              authorization vet402 signed has been used, for the payments vet402 recovers, and for the index of USDC
              payments that listed sellers receive. Those reads carry vet402&apos;s payer address, transaction hashes
              and the payout addresses of listed sellers. Their responses include the addresses of other payers to
              those sellers. These are already public on Avalanche C-Chain. No visitor data is sent to it.
            </li>
            <li>
              <strong>Resend</strong> (United States) — email delivery for the record-change
              notifications you asked for, for replies about a dispute, and for the pre-publication
              notices vet402 sends to sellers (see{" "}
              <a className="doc-link" href="#seller-notices">
                above
              </a>
              ); receives the recipient email address and the body of that message. vet402 does not use it for
              marketing email and sends no newsletter.
            </li>
            {/* 2026-10-31 オーナー承認: Microsoft Clarity（NEXT_PUBLIC_CLARITY_PROJECT_ID）。中身は #session-analytics。 */}
            <li>
              <strong>Microsoft Clarity</strong> (Microsoft Corporation, United States). Session
              recordings and heatmaps of how pages are used, with page text masked. It receives the data
              described under{" "}
              <a className="doc-link" href="#session-analytics">
                session analytics
              </a>
              . Visitors in the EEA, the UK and Switzerland are recorded only after they accept.
            </li>
            <li>
              <strong>GitHub</strong> (United States) — hosts vet402&apos;s public source code and
              issue tracker. If you open an issue or pull request there, it is published under your
              GitHub account and GitHub&apos;s own terms apply.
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
        {/* 2026-10-31: Clarity の _clck / _clsk と、選択を覚える vet402_analytics_consent を足した。
            ログインの cookie の記述は変えていない。 */}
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
            vet402 also sets <code className="text-brand-deep">vet402_analytics_consent</code> to
            remember your answer under Privacy choices, and Microsoft Clarity sets{" "}
            <code className="text-brand-deep">_clck</code> and{" "}
            <code className="text-brand-deep">_clsk</code> when it runs. These are described under{" "}
            <a className="doc-link" href="#session-analytics">
              session analytics
            </a>
            . vet402 sets no advertising cookies and tells Clarity that advertising storage is denied.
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
              (Stripe), and source code hosting (GitHub).
            </li>
            <li>
              <strong>United States and other countries where Microsoft runs Azure</strong>: session
              analytics (Microsoft Clarity). Microsoft does not publish a single storage region for
              Clarity.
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
              <strong>Responsibility.</strong> KIZUNA Creation is responsible for handling personal
              data in vet402, and access to the production database and hosting accounts is limited
              to the operator&apos;s accounts.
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
              <strong>Facilities.</strong> vet402 runs no servers of its own; the data sits with the
              providers named above, in the countries named above.
            </li>
          </ul>
        </section>

        {/* 2026-09-29 監査 4 周目: 電気通信事業法 27 条の 12（外部送信規律）。
            2026-11-09: サイト利用件数は first-party の POST のみ。Clarity は Project ID がある時だけ。 */}
        <section id="external-transmission" className="scroll-mt-24 space-y-2">
          <h2 className="sec-head">Information your browser sends to a third party</h2>
          <p>
            When session analytics runs, your browser sends information to Microsoft Clarity, as
            described under{" "}
            <a className="doc-link" href="#session-analytics">
              session analytics
            </a>{" "}
            below. Site usage counts go to vet402.com itself and are described under{" "}
            <strong>Site usage counts</strong> above. While Clarity runs, the browser may also connect
            to <code>c.bing.com</code>, a Microsoft domain used in Clarity&apos;s operation. Microsoft
            Clarity is the only third party vet402&apos;s pages send information to from your browser,
            except when you open Stripe&apos;s own checkout or portal pages.
          </p>
        </section>

        {/* 2026-10-31 オーナー承認: Microsoft Clarity。取るものは Microsoft の公式の説明
            （learn.microsoft.com/clarity: clarity-data・clarity-cookies・faq・consent-mode）に沿う。
            同意の扱いは src/lib/clarity.ts（EEA・UK・スイス・国不明は Accept まで読み込まない）。
            マスクは Strict（Clarity の Settings > Masking）と data-clarity-mask。 */}
        <section id="session-analytics" className="scroll-mt-24 space-y-2">
          <h2 className="sec-head">Session analytics (Microsoft Clarity)</h2>
          <p>
            vet402 uses Microsoft Clarity, a service of Microsoft Corporation, to see where pages are
            hard to use: which links are clicked, how far a page is scrolled, and where people stop.
            When it runs, your browser loads Clarity&apos;s scripts from <code>clarity.ms</code> and
            sends Clarity what Microsoft describes as the interactions on the page (mouse movements,
            clicks, scrolling, window resizing, text selection and input events), how the page is
            rendered (the layout and structure of its elements), page events such as page size and
            visibility, script errors and performance measures, the address and title of the page and
            the referring page, and your device type, browser, operating system and screen size.
            Microsoft also receives your IP address with each request and uses it to estimate your
            country. Clarity turns this into session replays and heatmaps that vet402 reads in the
            Clarity dashboard.
          </p>
          <p>
            While Clarity runs, the browser may also connect to <code>c.bing.com</code>, a Microsoft
            domain that Clarity uses during operation.
          </p>
          <p>
            <strong>Masking.</strong> vet402 runs Clarity in its Strict masking mode, so the text and
            images on the page are replaced with placeholders before they leave your browser. The
            page address and title are not masked. Clarity always masks what you type into input
            boxes and dropdowns. On top of that, vet402 marks the whole dashboard, the API key shown
            at sign-up, and the sign-up, login, search, lookup and notification fields with
            Clarity&apos;s <code>data-clarity-mask</code> attribute. Clarity does not run on the two
            pages that notification emails link to, because their addresses carry a token. vet402 does not send Clarity
            your email address, your API key or your account ID.
          </p>
          <p>
            <strong>Cookies.</strong> When Clarity runs, it sets two first-party cookies on
            vet402.com: <code>_clck</code>, which keeps a pseudonymous Clarity user ID for up to one year,
            and <code>_clsk</code>, which joins the pages of one visit into one recording and lasts
            one day. Microsoft
            lists further cookies on its own domains (CLID, MUID, MR, SM and ANONCHK), some of which
            Microsoft uses for advertising. vet402 tells Clarity that advertising storage is denied
            for every visitor. vet402 also sets <code>vet402_analytics_consent</code>, a first-party
            cookie that remembers your answer (granted or denied) for 180 days and holds nothing
            else.
          </p>
          <p>
            <strong>Visitors in the European Economic Area, the United Kingdom and
            Switzerland.</strong> If your request appears to come from one of these places, or if
            vet402 cannot tell where it comes from, Clarity is not loaded and nothing is recorded
            until you choose Accept on the banner at the bottom of the page. If you choose Decline,
            Clarity stays off. vet402 relies on your consent for this (Art. 6(1)(a) of the GDPR
            and the UK GDPR, and consent under Swiss data protection law). You can withdraw it at any time
            under Privacy choices below. Withdrawing does not affect recording made before you
            withdrew.
          </p>
          <p>
            <strong>Visitors everywhere else.</strong> Clarity runs by default, because session
            analytics is how vet402 finds and fixes what is hard to use. You can turn it off at any
            time under Privacy choices below. If your browser sends a Global Privacy Control signal,
            vet402 does not load Clarity, wherever you are and whatever you choose. Microsoft also offers its own
            opt-out for Clarity through the Digital Advertising Alliance at{" "}
            <a className="doc-link" href="https://optout.aboutads.info/">
              optout.aboutads.info
            </a>
            .
          </p>
          <p>
            <strong>Retention and Microsoft&apos;s own use.</strong> Clarity keeps recordings for 30
            days, and keeps favorited recordings, a random sample of recordings and heatmaps for up to
            9 months. vet402 cannot tell which recordings are yours, and
            Clarity can delete recordings only by deleting the whole project, so recordings expire on
            this schedule rather than on request. Microsoft stores Clarity data in its Azure cloud and
            is an independent controller of the data it receives, which it handles under the{" "}
            <a className="doc-link" href="https://www.microsoft.com/privacy/privacystatement">
              Microsoft Privacy Statement
            </a>
            . Choosing Decline after you accepted deletes the <code>_clck</code> and{" "}
            <code>_clsk</code> cookies on vet402.com and stops recording. Cookies that Microsoft set
            on its own domains stay until they expire or you clear them.
          </p>
          <div id="privacy-choices" className="scroll-mt-24 space-y-2">
            <p>
              <strong>Privacy choices.</strong> Open the banner again to accept or decline session
              analytics. Your answer applies to this browser.
            </p>
            <p>
              How the choice and Clarity fit together: in the EEA, the UK, Switzerland, or when vet402
              cannot tell your country, Clarity does not load until you choose Accept. Elsewhere it loads
              by default, and choosing Decline here stops it. If your browser sends a Global Privacy
              Control signal, Clarity does not load and the banner is not shown. Your answer is kept in a
              cookie for 180 days. Clarity never runs on the pages that carry a token from an email link
              (<code>/observatory/confirm</code> and <code>/observatory/unsubscribe</code>).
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
            closes the week, only the three aggregate counts for that week remain; they hold no hash and
            cannot be linked to a particular caller.
          </p>
          <p>
            To exercise any of these, email{" "}
            <a className="doc-link" href={SUPPORT_MAILTO}>
              {SUPPORT_EMAIL}
            </a>{" "}
            from the address on the account, or tell vet402 which address it was. One person reads that
            inbox; vet402 aims to acknowledge within 5 business days (Japan time) and to complete the
            request within 30 days. There is no charge. vet402 will say no only where the law allows it — for example where
            vet402 must keep billing records for tax purposes — and will say which exception it is relying on rather than just declining. If you are unhappy with how vet402
            handled it, you can complain to your local data-protection authority.
          </p>
          <p>
            Two things vet402 cannot do, and would rather say plainly than leave you to discover.
            First, vet402 cannot erase the blockchain: wallet addresses and their transaction history
            are public records on Base that vet402 reads, not records vet402 created or controls, so deleting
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
