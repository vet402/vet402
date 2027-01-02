import {
  ASYNC_FINAL_FAILURE_CONDITION_TEXT,
  decisionRulesTextAt,
  L2_SIBLING_DELIVERY_RULE_TEXT,
} from "@/lib/decision/rules-text";
import { FIND_USES_RULE } from "@/lib/find/find-handler";
import type { Metadata } from "next";
import Link from "next/link";
import { headers } from "next/headers";
import {
  citeAs,
  pageMetadata,
  breadcrumbJsonLd,
  publisherOrg,
  OBSERVATORY_SNAPSHOT_CONCEPT_DOI_URL,
  OBSERVATORY_SNAPSHOT_REPO_URL,
} from "@/lib/seo";
import { SITE_URL } from "@/lib/site-url";
import { safeJsonLd } from "@/lib/util/json-ld";
import TrackView from "@/components/site/TrackView";
import TrackedLink from "@/components/site/TrackedLink";
import {
  MIN_CONSECUTIVE_FAILS_TO_PUBLISH,
} from "@/lib/observatory/l0-probe";
import { BAZAAR_RETIRED_410_METHODOLOGY_SENTENCE } from "@/lib/observatory/bazaar-retired-410";
import { SETTLE_DROP_MIN_PREV_CALLS, SETTLE_DROP_RATIO } from "@/lib/observatory/catalog-diff";
import {
  EIP3009_CHAINS_TEXT,
  NONCE_BOUND_CHAINS_TEXT,
  PINNED_ASSETS_WITH_ISSUER_TEXT,
} from "@/lib/observatory/settlement-assets";
import {
  FIRST_PURCHASE_DAILY_QUOTA,
  MATURE_SETTLED_MIN,
  MATURE_SWEEP_WINDOW_DAYS,
  PRIORITY_SELLER_HOSTS,
  PRIORITY_SWEEP_WINDOW_DAYS,
  SWEEP_WINDOW_DAYS,
} from "@/lib/observatory/l1-runner";
import {
  DYNAMIC_PRIORITY_MAX_PRICE_UNITS,
  DYNAMIC_PRIORITY_MIN_PAYERS_30D,
  DYNAMIC_PRIORITY_TOP_N,
} from "@/lib/observatory/l1-priority";
import { PINNED_PURCHASES_SOURCE } from "@/lib/observatory/pinned-purchases";
import {
  getObservatoryStatsCached,
  getUnverifiedBreakdownCached,
} from "@/lib/observatory/cached-reads";
import { METHODOLOGY_LAST_CHANGED, methodologyVersionLine } from "@/lib/observatory/methodology-document-version";
import { L2_EXAMPLE_KEYS_CONDITION_TEXT } from "@/lib/decision/rules-text";
import { OBSERVATORY_VOCABULARY, vocabularyJsonLd } from "@/lib/observatory/vocabulary";
import MethodologyVocabularyFold from "@/components/observatory/MethodologyVocabularyFold";
import { MAX_PER_PURCHASE_UNITS } from "@/lib/observatory/x402-payer";
import {
  DECLARED_QUERY_MAX_BYTES,
  DECLARED_QUERY_MAX_PARAMS,
  DECLARED_URL_MAX_BYTES,
} from "@/lib/observatory/declared-input";
import {
  CENSUS_PER_RUN,
  DAILY_BUDGET_USD,
  OVER_DIME_DAILY_CAP_USD_DEFAULT,
  PROVEN_MIN_AGE_DAYS,
  PROVEN_MIN_DELIVERED_DAYS,
  UNPROVEN_DAILY_CAP_USD_DEFAULT,
  UNPROVEN_PURCHASE_CAP_USD_DEFAULT,
} from "@/lib/observatory/budget";
import { REQUIRED_CONFIRMATIONS } from "@/lib/observatory/settlement-verify";
import { LATE_SETTLEMENT_BACKDATE_MINUTES, LATE_SETTLEMENT_WINDOW_MINUTES } from "@/lib/settlements/recover-late";
import {
  L1_CELO_PAID_TIMEOUT_MS,
  L1_CELO_PAID_TIMEOUT_SINCE,
  L1_LONG_WAIT_MAX_PER_RUN,
  L1_LONG_WAIT_PAID_TIMEOUT_MS,
  L1_REQUEST_TIMEOUT_MS,
  L1_XRPL_PAID_TIMEOUT_MS,
  L1_XRPL_PAID_TIMEOUT_SINCE,
} from "@/lib/observatory/l1-timing";
import { L0_REASON_CODES } from "@/lib/observatory/l0-reasons";
import { L0_BODY_CAP_BYTES, L0_BODY_CAP_RAISED_ON } from "@/lib/observatory/l0-probe";
import { formDisputeQueueSentence } from "@/lib/observatory/dispute-ack";
import { l0ProbeScheduleLabel, l1LongWaitScheduleLabel, priorityRetestScheduleLabel } from "@/lib/observatory/l0-schedule";
import { PRIORITY_RETEST_PAUSED, priorityRetestPriceLabel } from "@/lib/observatory/priority-retest-price";
import { SELLER_RETEST_MAX_PER_RUN } from "@/lib/observatory/seller-retest-requests";
import { TEMPO_REQUIRED_CONFIRMATIONS } from "@/lib/observatory/settlement-verify-tempo";
import { MERKLE_ROOT_LINE_FROM_DAY, MERKLE_ROOT_LINE_PREFIX } from "@/lib/receipts/inclusion-proof";
import { getDailyRecordPublicKeys } from "@/lib/signing/daily-record";
import { ANCHOR_COMMITMENTS_TAG } from "@/lib/observatory/anchor-base";
import { RULE_CHANGE_PRIORITY_PER_HOST } from "@/lib/observatory/l0-rule-change";
import { DECLARATION_NOT_CURRENT_MIN_STRONG_PASSES } from "@/lib/observatory/declaration-current";
import { PRICE_AT_OR_BELOW_SINCE } from "@/lib/observatory/price-at-or-below";
import { TableScroll } from "@/components/site/TableScroll";
import { MethodologyL1IdentityParagraph } from "@/components/observatory/MethodologyL1IdentityParagraph";
import { MEASUREMENT_PAYERS } from "@/lib/settlements/measurement-payers";
import { SELLER_DECLARED_WALLETS } from "@/lib/settlements/seller-declared-wallets";
import { SELLER_NAMED_TX_NOT_FOUND_AFTER_DAYS, SELLER_NAMED_TX_NOT_FOUND_MIN_DAYS } from "@/lib/sellers/fix-modes";
import { BASE_DECLARED_QUERY_SINCE_LABEL, queryUnsentUntilSentence, utcSecondsLabel } from "@/lib/observatory/request-query";
import { DELIVERY_VALUE_DEFINITIONS, DELIVERY_VALUES_SOURCE_NOTE } from "@/lib/observatory/delivery-values";
import { DELIVERY_CSV_BODY_BYTES_NOTE, DELIVERY_CSV_HEADER_NOTES, DELIVERY_CSV_WHOSE_PURCHASES } from "@/lib/observatory/delivery-export";
import { RETEST_L2_STALE_AFTER_DAYS } from "@/lib/observatory/retest-sellers-sql";
import { DECLARED_BODY_SENT_SINCE } from "@/lib/observatory/request-body";
import { PAYER_FUNDS_GATE_SINCE } from "@/lib/observatory/payer-balance-history";
import { ASYNC_FOLLOW_MAX_ATTEMPTS, ASYNC_FOLLOW_MIN_INTERVAL_HOURS } from "@/lib/observatory/async-result-follow";
import { BASE_PAYER_PERIODS, shortPayer } from "@/lib/sellers/payers";

const MAX_PER_PURCHASE_USD = Number(MAX_PER_PURCHASE_UNITS) / 1_000_000;

/**
 * /observatory/methodology — the definitions page (design §5).
 *
 * Everything the observatory publishes points here. The page states what is
 * measured, what is NOT measurable without purchasing, and the two fairness
 * commitments: unverified ≠ failure, and no special treatment for our own
 * listings (a verifier that special-cases itself is flagging its own fraud).
 */

import { METHODOLOGY_BLURB, METHODOLOGY_IN_60, METHODOLOGY_TITLE } from "@/lib/observatory/methodology-copy";
import { METHODOLOGY_SEO_TITLE } from "@/lib/og/zero-click-1130-copy";
import { isRecordsUnread, readDecoration, readRecord } from "@/lib/public/records-read";
import { PublicRecordsFailedPage } from "@/components/site/PublicRecordsFailedPage";

export const metadata: Metadata = pageMetadata({
  // 2026-11-30 SEO: 15 impressions and 0 clicks (GSC 2026-10-31..11-27). The title says what the page explains.
  title: METHODOLOGY_SEO_TITLE,
  description: METHODOLOGY_BLURB,
  path: "/observatory/methodology",
  markdown: true,
});

export const revalidate = 3600;

export default async function ObservatoryMethodologyPage() {
  const at = new Date();
  // 2026-09-04 外部監査 E・P1-8: §2 は「unverified の主因は method の未申告」と
  // 言い続けていたが、実測ではそれが 1 件で unverified は 12,305 件だった。
  // 順位を散文で書くとまた腐るので、実測を出す。
  const unverifiedRead = await readRecord(() => getUnverifiedBreakdownCached());
  if (isRecordsUnread(unverifiedRead)) {
    return <PublicRecordsFailedPage title={METHODOLOGY_TITLE} />;
  }
  const unverified = unverifiedRead;
  // 2026-09-05 セキュリティ監査 S-4 / S-17: settled を 1 段で出していたので、nonce 束縛の
  // 前後で証拠の強さが違うことが読者に見えなかった。旧行は降格しない（持っていない証拠で
  // 無実の売り手を refuted にしない・2026-09-04 の決定）。強度のラベルと件数を足すだけで、
  // 件数そのものは 1 行も動かさない。散文に件数を焼くと腐るので、公開 API と同じ reader から
  // 生きた内訳を出す（頁は cached 読み）。
  // §6 の本文に "/files/*" があり、claims 抽出器はそこを行コメントの開始と読む。ここに
  // JSX ブロックコメントを置くとその偽コメントの終端になって走査範囲が動くので、置かない。
  // Decorative: L1 settlement tier counts in §6.
  const l1Tiers = await readDecoration(() => getObservatoryStatsCached().then((st) => st.l1), null);
  const dailyRecordKeys = getDailyRecordPublicKeys();
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  const breadcrumb = breadcrumbJsonLd([
    { name: "Home", path: "/" },
    { name: "Observatory", path: "/observatory" },
    { name: "Methodology", path: "/observatory/methodology" },
  ]);
  const article = {
    "@context": "https://schema.org",
    "@type": "TechArticle",
    headline: METHODOLOGY_SEO_TITLE,
    description: METHODOLOGY_BLURB,
    url: `${SITE_URL}/observatory/methodology`,
    dateModified: METHODOLOGY_LAST_CHANGED,
    author: publisherOrg(),
    publisher: publisherOrg(),
    inLanguage: "en",
  };

  // Short DefinedTermSet JSON-LD (first sentence per term) keeps the terms machine-readable at a small size. §10 keeps the full definitions.
  const vocabulary = vocabularyJsonLd(SITE_URL, { short: true });

  return (
    <main className="rfc-doc px-4 pt-8 pb-4 sm:px-6 md:px-8 md:pt-12">
      <TrackView event="methodology_view" />
      <article className="sheet">
        <script
          type="application/ld+json"
          nonce={nonce}
          suppressHydrationWarning
          dangerouslySetInnerHTML={{ __html: safeJsonLd(breadcrumb) }}
        />
        <script
          type="application/ld+json"
          nonce={nonce}
          suppressHydrationWarning
          dangerouslySetInnerHTML={{ __html: safeJsonLd(article) }}
        />
        <script
          type="application/ld+json"
          nonce={nonce}
          suppressHydrationWarning
          dangerouslySetInnerHTML={{ __html: safeJsonLd(vocabulary) }}
        />
        <div className="doc-head doc-head-compact">
          <div className="doc-head-col">
            <span>Independent Measurement</span>
            <span>Methodology: L0, L1, L2</span>
            <span>{methodologyVersionLine()}</span>
          </div>
          <div className="doc-head-col">
            <span>vet402</span>
            <span>
              <Link href="/observatory" className="underline">
                Back to the register
              </Link>
            </span>
            <span>Facts only · no composite scores</span>
          </div>
        </div>

        <h1 className="doc-title mt-8">{METHODOLOGY_TITLE}</h1>
        <p className="doc-p mt-4">
          vet402 checks each x402 endpoint at three levels, L0, L1 and L2, and this page defines each one.
          Chain pages for the purchase lanes are at{" "}
          <Link href="/x402/chains" className="doc-link">
            x402 and MPP payments by chain
          </Link>
          .
        </p>
        <div className="rule-double mx-auto mt-6 w-full max-w-[34ch]" />

        {/* The 0 to 100 payee, wallet, and agent score APIs were deprecated in September 2026. */}
        <div className="mt-8 flex flex-col gap-1 sm:flex-row sm:gap-0">
          <p className="shrink-0 text-brand-deep sm:w-[10ch]">In 60 seconds</p>
          <p className="min-w-0 max-w-[62ch] text-brand">
            {METHODOLOGY_IN_60.replace(/section 10\.$/, "")}
            <a href="#vocabulary" className="underline">
              section 10
            </a>
            .
          </p>
        </div>

        <h2 className="sec-head">
          <span className="sec-no">0.</span>
          <span>Where the catalog comes from</span>
        </h2>
        <p className="doc-p">
          Every endpoint on this page was discovered through the <strong>CDP x402 Bazaar</strong>,
          the Circle x402 discovery, or the MPP directory (and equivalent public discovery
          surfaces). Those catalogs are the measured population, not
          the whole x402 economy: discovery surfaces vet402 does not read are outside the routes vet402 probes
          or purchase. A chain can be absent from <code>byChain</code> for that reason, and it can
          also sit there with a small count because part of its listings reach this catalog and
          part do not. Either way the figure is a coverage limit of this observatory, not a finding
          about that chain. The catalog is an input; the measurements are the record.
          For a listing read from the Circle x402 discovery, the network vet402 stores is the first accept on a mainnet that vet402 can sign, excluding GatewayWalletBatched. When no such accept exists, the network is Arc if the listing has an Arc GatewayWalletBatched accept. Otherwise the network is the first accept. Listings read from the CDP Bazaar keep the first accept as the stored network.
          Listings from the Circle x402 discovery can be Base purchase candidates when that stored network is Base. They share the first-purchase quota for a UTC day and the day&apos;s budget with listings from the CDP Bazaar. In the C1 run, listings from the Circle x402 discovery with no probe yet take at most one third of the remaining places, so a listing that already has a probe keeps a place in that run.
        </p>

        <h2 className="sec-head">
          <span className="sec-no">1.</span>
          <span>What L0 measures</span>
        </h2>
        <p className="doc-p">
          An L0 probe sends one request to a catalog-listed endpoint, with no payment
          attached. The request uses the HTTP method the catalog entry declares when that
          method is GET, POST, HEAD, or DELETE. When the entry declares no method, or a
          method outside that set, the request uses GET. Two failures in a row on that
          request can be published as fail (section 3). Under the x402 protocol a compliant server answers{" "}
          <code>HTTP 402 Payment Required</code> with an <code>accepts</code> array before
          executing anything, so the probe is free, side-effect free, and observable. vet402 records
          whether 402 came back, whether <code>accepts</code> parses, whether the advertised
          price, asset, network and receiving address agree with what the catalog declares, and
          the latency, each with a timestamp and a response digest kept as evidence.
        </p>
        {/* 2026-12-06: 宣言額以下は一致（src/lib/observatory/price-at-or-below.ts）。L0 と L1 が同じ述語を使う。 */}
        <p className="doc-p" id="price-at-or-below">
          <strong>A price at or below the listing.</strong> Since {PRICE_AT_OR_BELOW_SINCE} an accept in
          the asset the catalog declares, on the network it declares, that asks more than 0 and no more
          than the declared amount agrees with the listing. A buyer then pays no more than the listing
          shows, so this is not recorded as <code>price_mismatch</code>, and an L1 purchase pays the
          amount the <code>402</code> asks. An amount above the listing, another asset, another network
          or 0 is still a <code>price_mismatch</code>, and the per-purchase ceiling applies as before.
          Before that date the rule covered Hedera HBAR, whose sellers recompute the HBAR amount from a
          USD price per request. Other listings needed the exact declared amount.
        </p>
        <p className="doc-p" id="l0-stale-declaration">
          <strong>Stale Bazaar declarations.</strong> When a CDP Bazaar listing has not been listed in the
          last {DECLARATION_NOT_CURRENT_MIN_STRONG_PASSES} Bazaar passes that read at least 95% of the catalog pages, the probe does not compare
          the live <code>402</code> challenge to that catalog declaration for price. If the challenge&apos;s{" "}
          <code>payTo</code> or network would contradict that stale declaration, the probe is recorded{" "}
          <strong>unverified</strong> (<code>stale_declaration</code>), not <strong>pass</strong> or{" "}
          <strong>fail</strong>. The probe still records whether <code>402</code> came back and whether{" "}
          <code>accepts</code> parses. A listing with source <code>vet402_evm_lane</code> is measured the same
          way, because it stores the price and <code>payTo</code> of the last vet402 purchase in place of a
          seller declaration. A <code>vet402_delivery_ledger</code> listing is still compared with its stored
          price, <code>payTo</code> and network.
        </p>

        <h2 className="sec-head">
          <span className="sec-no">2.</span>
          <span>The verdict vocabulary</span>
        </h2>
        <p className="doc-p">
          <strong>pass</strong>, the probe received 402 and the challenge was consistent with the
          catalog declaration. <strong>fail</strong>, the probe contradicted that: no 402 (any
          other status), a DNS, timeout or connection failure, a challenge with no payable accept,
          or a challenge whose price or receiving address contradicts the catalog; the specific
          reason code is always recorded, and each code is defined in the table below. <strong>unverified</strong>. unverified means vet402 does not have grounds to publish either pass or fail yet. It is not a failure and is never counted as one: it is an entry not yet reached by the rolling schedule, an entry whose failing probe has not met the publication gate, an entry recorded as path_template, or the remainder after the three above. The remainder includes a latest reason of rate_limited, tls, request_shape, or unsafe_target. It also includes a latest reason of method_undeclared, for which no request was sent before 2026-09-02, and body_over_cap, for which a 402 came back and the body was not read to the end. A listing that declares no HTTP method, or a method other than GET, POST, HEAD, or DELETE, is measured with GET, and two consecutive failures of that probe can be published as fail.
        </p>
        {unverified && unverified.total > 0 && (
          <>
            <p className="doc-p">
              What that bucket is actually made of, over the endpoints on record at the time this
              page was rendered:
            </p>
            <ul className="doc-p list-disc space-y-1 pl-5">
              <li>
                {unverified.notYetProbed.toLocaleString()} not yet probed: the rolling schedule has
                not reached them
              </li>
              <li>
                {unverified.singleFailGateNotMet.toLocaleString()} with a failing probe that has not
                met the publication gate in section 3
              </li>
              <li>
                {unverified.pathTemplate.toLocaleString()} whose listed URL still contains an
                unfilled path parameter (<code>path_template</code>, below)
              </li>
              <li>
                {unverified.otherNotReached.toLocaleString()} are the remainder after the three
                counts above. The remainder includes a latest reason of <code>rate_limited</code>,{" "}
                <code>tls</code>, <code>request_shape</code>, or <code>unsafe_target</code>. It also
                includes a latest reason of <code>method_undeclared</code>, for which no request was
                sent before 2026-09-02, and <code>body_over_cap</code>, for which a 402 came back
                and the body was not read to the end.
              </li>
            </ul>
            <p className="doc-p">
              Those four sum to {unverified.total.toLocaleString()}, which is the same figure{" "}
              <code>publishedUnverified</code> reports at{" "}
              <code>/api/v1/observatory/state</code>. Until 2026-09-04 this section said the usual
              cause was the undeclared method. The four counts above are what the bucket is made of.
              A listing with no declared HTTP method does not have a line of its own in this breakdown. A listing with no
              declared HTTP method, or a method other than GET, POST, HEAD, or DELETE, is probed
              with GET. Two failures in a row on that probe can be published as fail.
            </p>
          </>
        )}
        <p className="doc-p">
          <strong>path_template</strong>, the listed URL still contains an unfilled path
          parameter (<code>/v1/entreprise/:siren</code>, <code>/items/{"{id}"}</code>,{" "}
          <code>/files/*</code>). vet402 does not know the real value, so no request is sent. The
          probe is recorded as <code>unverified</code> with this reason, and the endpoint is
          never purchased from, a 4xx from a request vet402 could not have formed correctly is vet402&apos;s
          limitation, not the seller&apos;s failure. Since 2026-09-17 a path segment with a
          modifier (<code>/airline/:rest*</code>) counts as well.
        </p>
        <p className="doc-p">
          <strong>request_shape</strong>, an MPP endpoint (Tempo) that answers <code>400</code>{" "}
          or <code>422</code> with no <code>Payment</code> challenge validated the shape of the
          request before asking for payment. vet402 does not guess a request body or query: an L0
          probe stays one request, with an empty JSON body at most, so the endpoint has not been
          measured and the probe is recorded <code>unverified</code> with this reason, the same
          principle as <code>path_template</code>. Since {L0_BODY_CAP_RAISED_ON} the same applies
          to any unpaid <code>POST</code>: the probe carries <code>{"{}"}</code>, and a{" "}
          <code>400</code> or <code>422</code> with no payment challenge says the endpoint
          checked an input vet402 did not send, which is how paid requests are already treated
          (section on request bodies below). vet402 chose this over sending the declared body. A body
          the seller&apos;s handler accepts could make it run (a sign-up, a message) if the wall
          did not ask for payment first, and an L0 probe must not cause work. One exception since
          2026-11-22: a <code>POST</code> seller vet402 added itself (source <code>operator</code>,
          src/lib/observatory/operator-listings.ts) gets the example body written in that list, a
          read of a public profile, and a <code>400</code> or <code>422</code> to it is still{" "}
          <code>unverified</code> with this reason. Earlier probes
          recorded those answers as a <code>no_402</code> fail; the rows stay as they were, and
          the endpoint&apos;s page says so next to each one. MPP probes send{" "}
          <code>Accept-Payment: tempo/charge</code>, the header the reference client sends, because
          some walls answer with plain content without it. An MPP endpoint that answers 402 with an
          x402 envelope and no Payment challenge is a failure with reason{" "}
          <code>no_mpp_challenge</code>: the wall is not one an MPP client can pay.
        </p>
        <h3 className="doc-p font-semibold" id="l0-reasons">
          L0 reason codes
        </h3>
        <p className="doc-p">
          A probe that is not a <code>pass</code> records one of these codes. The
          endpoint&apos;s page prints the code with one line saying what was wrong, from what the
          probe recorded: which part of the envelope was missing, or the declared and the offered
          values side by side. Since {L0_BODY_CAP_RAISED_ON} a probe reads up to{" "}
          {(L0_BODY_CAP_BYTES / 1024).toLocaleString("en-US")}&nbsp;KB of the <code>402</code> body.
          Before that it read 4,000 bytes, so an x402 v1 envelope longer than that (v1 carries the
          envelope in the body, not in a header) could not be parsed and was recorded as <code>accepts_invalid</code>: a
          measuring error on vet402&apos;s side, not the seller&apos;s. Those rows are kept and marked on the
          endpoint&apos;s page; the next probe replaces the published verdict.
        </p>
        {/* 2026-09-29 監査 6 周目: 旧規則の行に乗った公開 fail を、次のプローブ任せにせず先に測り直す（l0-rule-change.ts）。 */}
        <p className="doc-p" id="l0-rule-change">
          <strong>Re-measuring what the earlier rules published.</strong> A published fail whose
          two newest probes include a row recorded under the rules before {L0_BODY_CAP_RAISED_ON}{" "}
          , an unpaid <code>POST</code> answered <code>400</code> or <code>422</code> counted
          as <code>no_402</code>, an <code>accepts_invalid</code> read from a body cut at 4,000
          bytes, or a <code>price_mismatch</code> or <code>metadata_mismatch</code> recorded
          without the values compared , is measured again first. The scheduled C1 probe run
          puts those endpoints ahead of the rest of its list, up to {RULE_CHANGE_PRIORITY_PER_HOST} per host per
          run with the hosts taken in turn, and a one-off pass re-probes the rest at no more than
          one request per second to any one domain. Since {PRICE_AT_OR_BELOW_SINCE} the same applies to a
          published fail resting on a <code>price_mismatch</code> whose recorded <code>402</code> offered
          the declared asset on the declared network at an amount above 0 and below the listing. vet402 does not re-label the recorded rows instead.
          they do not hold what the current rules look at (whether a <code>400</code> carried a
          payment challenge, how long the body was, the values compared). The old rows stay. When
          the re-probe changes the published verdict, the change is written to the{" "}
          <Link href="/corrections" className="underline">
            correction log
          </Link>{" "}
          with the reason <code>reverify</code> (<code>after.trigger</code>{" "}
          <code>rule_change_reprobe</code>), in the same database statement as the new probe row.
          The rule for publishing a fail is unchanged , the two newest probes both failed
          , so an endpoint that fails again under the current rules stays a fail, now with
          the values compared on its page, and keeps that priority until both of its newest probes
          were recorded under the current rules.
        </p>
        {/* 2026-12-06: /x402/seller-disputes の判定が指す節。文は記録頁・規約と同じ formDisputeQueueSentence（e8e549f4・2026-10-21）。 */}
        <p className="doc-p" id="l0-disputes">
          <strong>Disputes.</strong> A dispute does not delete or edit a recorded probe. The next probe is written as a
          normal row, a passing probe becomes the published verdict, and a fail is published only after{" "}
          {MIN_CONSECUTIVE_FAILS_TO_PUBLISH} consecutive failing probes. Since 2026-10-21:{" "}
          {formDisputeQueueSentence(l0ProbeScheduleLabel())} Each dispute and vet402&apos;s decision is listed on{" "}
          <Link href="/x402/seller-disputes" className="underline">
            x402 seller disputes
          </Link>
          .
        </p>
        <TableScroll label="L0 reason codes">
          <table className="fact-table">
            <caption className="sr-only">L0 reason codes</caption>
            <thead>
              <tr>
                <th scope="col">Code</th>
                <th scope="col">Verdict</th>
                <th scope="col">Meaning</th>
              </tr>
            </thead>
            <tbody>
              {L0_REASON_CODES.map((r) => (
                <tr key={r.code}>
                  <td>
                    <code>{r.code}</code>
                  </td>
                  <td>{r.verdict}</td>
                  <td>{r.meaning}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroll>
        <p className="doc-p">
          <strong>
            That principle is about the request, not about the URL, so it applies to the body and
            the authentication header too.
          </strong>{" "}
          A bare listing declares a URL, a price and a payee; it does not hand vet402 an API key, and
          vet402 carries no credential of the seller&apos;s. What JSON body a <code>POST</code> expects
          is a different matter: a listing that carries the Bazaar discovery extension declares it
          as <code>extensions.bazaar.info.input.body</code>, and the same declaration rides on the{" "}
          <code>402</code> the endpoint answers vet402&apos;s first unpaid request with. Since 2026-09-17, when that
          402 declares a JSON object or array of at most 16&nbsp;KB, the paid <code>POST</code>{" "}
          sends that body as declared, without editing it, and only to the seller&apos;s own
          origin (a redirect that would carry it to another origin is not followed; the row keeps
          the redirect&apos;s status), and the row records{" "}
          <code>requestBody: declared</code>. Otherwise vet402 sends <code>{"{}"}</code> and records{" "}
          <code>requestBody: empty</code>. A seller vet402 added itself from its checked-in list
          (source <code>operator</code>, src/lib/observatory/operator-listings.ts) can carry an example body
          vet402 wrote there; when the 402 declares no body, vet402 sends that example (also on the unpaid
          request) and records <code>requestBody: operator_example</code>. A declared body always comes first.
          Before that date every paid{" "}
          <code>POST</code> carried <code>{"{}"}</code>, declaration or not. The ledger export
          carries that record as the column <code>request_body</code>: <code>declared</code>,{" "}
          <code>empty</code>, <code>operator_example</code>, <code>pay_skills_example</code> (an example body from
          vet402&apos;s checked-in list of pay.sh catalog sellers, source <code>pay_skills</code>), or{" "}
          <code>none</code> for a paid request formed with no body, which rows record from 2026-09-20
          12:07 UTC. A blank cell means the row holds no record, rows before 2026-09-17, bodiless
          requests before 2026-09-20 12:07 UTC, and rows that ended before a paid request went out,
          and is not the same as <code>empty</code>. From 2026-09-20 12:07 UTC a <code>declared</code>{" "}
          row also carries <code>request_body_sha256</code>, the SHA-256 of the exact bytes vet402 sent
          (earlier <code>declared</code> rows have none), and so does every{" "}
          <code>operator_example</code> and <code>pay_skills_example</code> row. vet402
          does not republish the body. It is the seller&apos;s text, and the seller&apos;s own{" "}
          <code>402</code> shows it to anyone who asks. So when a paid request comes back{" "}
          <code>400</code> (the request is malformed), <code>401</code> or <code>403</code> (not
          authenticated), <code>404</code> or <code>422</code>, the most likely explanation is the
          same one vet402 already accepts for a template URL:{" "}
          <strong>vet402 could not form the request correctly.</strong> Those rows are labelled{" "}
          <code>inconclusive</code> and are not counted against the seller: not toward a{" "}
          <code>BLOCK</code>, and not in the denominator for <code>delivered</code>. The label
          follows the reason, not whether money moved. Since 2026-09-05 it covered a settled
          payment answered with a 4xx; since 2026-09-17 it also covers a paid request answered
          with a 4xx other than <code>402</code> and no settlement receipt, which is what a seller
          that checks the request before settling it returns. Before that change the seller that
          declined to charge for a request vet402 got wrong was published in the harsher bucket. A{" "}
          <code>402</code> is different: it says the seller did not accept vet402&apos;s payment, and it
          stays counted, with one exception vet402 caused ourselves. From 2026-09-13 00:00 to
          2026-09-15 23:49 UTC vet402&apos;s Base payer wallet had run out of USDC, sellers answered vet402&apos;s
          unfunded payments with <code>402</code> (and some with a <code>5xx</code>, which during
          that window vet402 cannot separate from a seller failing on an empty payment), and those
          rows are held as{" "}
          <code>inconclusive</code> with the reason <code>payer_unfunded</code>; since 2026-09-17
          the runner reads the payer&apos;s USDC balance before signing and does not sign when it
          is short or cannot be read. The rows are not deleted, not hidden and not corrected away
         , the status and the HTTP code stay on the endpoint&apos;s page, the count is published as{" "}
          <code>l1.inconclusive</code> with the split in <code>l1.inconclusiveByReason</code>, and
          the ledger export carries the reason in its <code>held_reason</code> column. Since
          2026-11-08,{" "}
          <Link href="/sellers" className="underline">
            /sellers
          </Link>{" "}
          also puts a <em>settled</em> held row on the <em>seller&apos;s side</em> when the listing&apos;s 402
          declares an input, vet402 sent every declared input, and the paid request got 400 or 422 with a JSON
          answer whose <code>bodyHead</code> parses as a structured input validation error (FastAPI/pydantic{" "}
          <code>detail[].loc</code>, zod <code>issues[].path</code>, or <code>errors[].field|path|param</code>) with
          every cited location on the request input, not free text. Answers about payment, x402, authentication,
          headers or cookies stay held. Such a row counts on the seller&apos;s side once the listing has a
          seller-side failure on 2 different UTC days (any kind). Other held rows stay not sorted.{" "}
          <code>/api/v1/sellers/export.csv</code> follows <code>/sellers</code>. The ledger{" "}
          <code>export.csv</code> does not change. The export&apos;s <code>held_reason</code> and{" "}
          <code>status</code> columns are unchanged. A <code>5xx</code> is never held: a server fault is not something the paid
          request shape explains. Before 2026-09-05 every 4xx was published as settled-and-not-delivered,
          which reads as &ldquo;this named company took the money and did not deliver&rdquo;, see{" "}
          <Link href="/corrections" className="underline">
            /corrections
          </Link>
          .
        </p>
        {/* 2026-09-28: 売り手がドメインで自分の行を探す入口（/sellers）。分類の正典は src/lib/sellers/fix-modes.ts。
            2026-09-29 敵対的監査: 「どちらの側か」の定義と規則をここに書く（fix-modes.ts の判定の順と同じ）。 */}
        <p className="doc-p" id="whose-side">
          A seller on Base can look up its own purchase rows by domain at{" "}
          <Link href="/sellers" className="underline">
            /sellers
          </Link>
          , with what vet402 saw, what to fix and whose side each failure was on;{" "}
          <Link href="/sellers/fix-first" className="underline">
            /sellers/fix-first
          </Link>{" "}
          groups the failures by kind.
        </p>
        {/* 2026-09-29 第2巡の敵対的監査: 原則を逆にした。seller の側は「vet402 に落ち度が無いと行の記録で示せる」行だけ。
            条件 (a)〜(e) は src/lib/sellers/fix-modes.ts の evidenceOf と同じ順・同じ中身。 */}
        <p className="doc-p">
          <strong>Whose side.</strong> Since 2026-09-29 a failed purchase is put on{" "}
          <em>the seller&apos;s side</em> when the row itself shows that vet402 was not at fault, and not
          otherwise. The row has to show each of these, checked in this order: (a) vet402 signed a
          payment. A row where it did not (no <code>402</code> to the unpaid request, a{" "}
          <code>402</code> offering no option vet402 can sign such as an <code>upto</code> scheme, or
          a price above the listing or a <code>payTo</code> that differs from it) is marked{" "}
          <em>not bought: vet402 did not pay</em> and is not an L1 result. (b) It signed the{" "}
          <code>exact</code> scheme for USDC at the price the listing declares (or, since {PRICE_AT_OR_BELOW_SINCE}, at a lower amount the <code>402</code> asked) and the <code>payTo</code> it declares.
          The signed amount, asset and <code>payTo</code> are on the row. (c) Its payer wallet held at
          least the price when it signed. Since {utcSecondsLabel(PAYER_FUNDS_GATE_SINCE)} the runner reads the balance before
          signing and does not sign when it is short; for earlier purchases on Base the balance is rebuilt
          from the wallet&apos;s own USDC transfers on-chain. The payer on Base has been{" "}
          {BASE_PAYER_PERIODS.map((p, i) => (
            <span key={p.address}>
              {i > 0 ? (i === BASE_PAYER_PERIODS.length - 1 ? ", and " : ", ") : ""}
              <code>{shortPayer(p.address)}</code>{" "}
              {p.until ? `for the purchases from ${p.from} to ${p.until}` : `since ${p.from}`}
            </span>
          ))}
          ; a transaction from August 2026 shows the first of these as the sender. (d) It sent the input the listing declares
          (body, query, headers and path parameters), and the row records what it sent. vet402 sends no
          request headers of the seller&apos;s and does not fill path parameters, so a listing that
          declares them is not sorted; a row from before vet402 recorded the query it sent on Base
          ({BASE_DECLARED_QUERY_SINCE_LABEL}) is not sorted. (e) The seller answered explicitly (an HTTP status, a
          receipt that does not match the chain, a signed payment refused with <code>402</code>) or had
          its full declared time: when the paid request got no answer within{" "}
          {(L1_REQUEST_TIMEOUT_MS / 1000).toString()} seconds, the seller&apos;s side needs the
          listing&apos;s <code>maxTimeoutSeconds</code> to be no longer than that and the row to name
          no transfer. A paid request on Celo waits{" "}
          {(L1_CELO_PAID_TIMEOUT_MS / 1000).toString()} seconds, since {L1_CELO_PAID_TIMEOUT_SINCE}, because some Celo facilitators answer only after the on-chain receipt. A paid request on XRPL waits{" "}
          {(L1_XRPL_PAID_TIMEOUT_MS / 1000).toString()} seconds, since {L1_XRPL_PAID_TIMEOUT_SINCE}, because some sellers answer only after the ledger settlement is confirmed. A purchase made on the long-wait run (see below) waits{" "}
          {(L1_LONG_WAIT_PAID_TIMEOUT_MS / 1000).toString()} seconds for the paid answer. The rule uses the wait recorded on the row. A signed payment refused with <code>402</code> on a paid request that
          carried the declared body or query (which the first unpaid request did not) is not sorted either.
          The seller page shows,
          for each row, the terms vet402 signed or the options the <code>402</code> offered, the input it
          sent, and the listing&apos;s <code>maxTimeoutSeconds</code>.
        </p>
        {/* 2026-09-29 第4巡（名指しされた売り手の弁護士の立場）: 1 回の失敗では確定しない・行ごとの証拠を公開・
            逆方向の誤り（売り手に不利）の区分。規則は src/lib/sellers/fix-modes.ts の classifySellerRow。 */}
        <p className="doc-p">
          <strong>Two days before the seller&apos;s side.</strong> A row that shows all of (a) to (e) is not yet on the
          seller&apos;s side on its own. It goes there only when the same listing has such a failure on at least two
          different days (UTC); until then it reads <em>not sorted: one failure so far</em>, with what happened and the
          fix shown as they are. The rows on the seller&apos;s side are marked &ldquo;attribution under review&rdquo; while
          that review runs (it has no set date), and a seller page carries the review notice when it has such a row. For each signed row
          the seller page publishes what the row recorded about the payment and the answer: the scheme, amount,{" "}
          <code>payTo</code> and one-time nonce vet402 signed (<code>validBefore</code> is not recorded, and the page
          says so), and the paid request&apos;s HTTP status, <code>Content-Type</code>, and whether a{" "}
          <code>PAYMENT-RESPONSE</code> came back, with its <code>success</code> and <code>errorReason</code>. The
          answer&apos;s body and other header values are not published. Each row links to the dispute form on the
          listing&apos;s record page, with the purchase time filled in.
        </p>
        <p className="doc-p">
          <strong>Errors against the seller.</strong> Three kinds of row used to read worse for the seller than the
          record allows, and are sorted as follows. A payment that settled before the seller refused an input vet402 had
          not sent (the body or query periods below) reads <em>not sorted: charged, then rejected an input vet402 had
          not sent</em>: both facts stand, and it is counted against neither side. A paid request that answered{" "}
          <code>2xx</code> while the seller named a settlement transaction, although its receipt did not say success,
          awaits on-chain verification like any other receipt instead of reading as a failure. A <code>2xx</code> or{" "}
          <code>4xx</code> with no receipt, for which vet402&apos;s payer&apos;s transfer of exactly the price to the listing&apos;s
          address landed in the window, is linked to that transfer even when vet402&apos;s index did not hold it (see below).
          When the export&apos;s <code>held_reason</code> and the page name different causes for the same row (for
          example <code>unsettled_4xx</code> in the export, vet402&apos;s wallet holding less than the price on the page), the
          row says both.
        </p>
        <p className="doc-p">
          <em>vet402&apos;s side</em>: the row shows the cause was vet402&apos;s or a limit of vet402&apos;s. The payer
          wallet vet402 pays from had run out of USDC (<code>payer_unfunded</code>, 2026-09-13 to 2026-09-15), or held
          less than the price by the rebuilt balance (for example on 2026-09-12 18:02 UTC); a paid POST
          was refused with <code>400</code>, <code>415</code> or <code>422</code> before{" "}
          {utcSecondsLabel(DECLARED_BODY_SENT_SINCE)}, when vet402 sent an empty JSON body although the listing declares one; a paid request on
          Base was refused with <code>400</code> or <code>422</code> before {BASE_DECLARED_QUERY_SINCE_LABEL}, when vet402
          did not add the query the listing declares; or vet402&apos;s own limits and errors.{" "}
          {queryUnsentUntilSentence({ capitalize: true })}, a signed paid request that the seller refused with{" "}
          <code>400</code> or <code>422</code>, with no record of the query vet402 sent, is on vet402&apos;s side when the listing
          declares a query. A row at or after that time on its chain, with no record of the query, is not on vet402&apos;s side
          for this reason. &ldquo;Declares&rdquo;
          is read from the same place vet402&apos;s request is built from: the example values in the
          listing&apos;s <code>extensions.bazaar.info.input</code>, as well as the names its schema
          marks required. <em>Not sorted</em>: a failed purchase that cannot show (b) to (e); a failure at a
          listing whose declared input is an example domain (<code>example.com</code>, <code>.org</code>,{" "}
          <code>.net</code>, or a name under <code>.example</code>, in the listing&apos;s input schema, its declared
          input, or its URL), because vet402 sends the values the listing declares and cannot show a placeholder was a
          valid input; a held row
          (a <code>held_reason</code> in the export) or a row awaiting on-chain verification; and a
          failure where no payment was taken, meaning no settlement receipt and no transaction on the
          row, whether the paid request got a <code>4xx</code> or a <code>2xx</code>. A seller that
          declares a miss is free is not failing when it does not charge for one.
        </p>
        <p className="doc-p">
          {/* 2026-09-29 監査 7 周目: 規則の文は rules-text.ts の正典から（手で書かない）。 */}
          The seller&apos;s side is the group these pages count as the seller&apos;s fault, and the decision API reads
          the same sorting. {decisionRulesTextAt(at)} Each listing on the seller page shows the decision API&apos;s answer at
          the time the page was read, with the codes that decided it first and the meaning of each from the reason-code
          table.
        </p>
        {/* 2026-09-29 第5巡: 売り手の名指した tx の期限（settlement-verifier.ts・fix-modes.ts の SELLER_NAMED_TX_NOT_FOUND_AFTER_DAYS）と、
            届かなかった L1 の行を載せる記録頁の noindex。 */}
        <p className="doc-p">
          <strong>A transaction the seller named that does not appear.</strong> A receipt&apos;s transaction that is
          not on-chain yet is re-read on later runs of the verifier and does not count either way; a read that
          fails (a timeout or a rate limit) is not counted as &ldquo;not found&rdquo;. On Base, Arc and Celo, when the chain
          has answered that the transaction does not exist on at least{" "}
          {SELLER_NAMED_TX_NOT_FOUND_MIN_DAYS.toString()} different days (UTC), it is{" "}
          {SELLER_NAMED_TX_NOT_FOUND_AFTER_DAYS.toString()} days after the purchase, the payment authorization vet402
          signed shows as unused on-chain, and one more read still finds nothing, the row is recorded as{" "}
          <em>seller-named tx not found</em>, with the date. A receipt&apos;s id that is not a transaction hash at
          all is recorded the same way after the same number of days, once the authorization shows as unused. A
          transfer vet402 linked itself, and a receipt that did not say success, are not closed this way. The change
          is logged on{" "}
          <Link href="/corrections" className="underline">
            /corrections
          </Link>
          . Until the seller pages leave <code>noindex</code>, the record page of a listing with any purchase that
          did not deliver is also <code>noindex</code> and is left out of the endpoint sitemap, and so is the record
          page of a listing whose latest published L0 verdict is not <code>pass</code>.
        </p>
        <p className="doc-p">
          <strong>How long vet402 waits for a payment.</strong> The runner waits up to{" "}
          {(L1_REQUEST_TIMEOUT_MS / 1000).toString()} seconds for each HTTP answer, including the
          answer to the paid request, and records the purchase from that answer; it does not wait
          on-chain at that point. A paid request on Celo waits{" "}
          {(L1_CELO_PAID_TIMEOUT_MS / 1000).toString()} seconds, since {L1_CELO_PAID_TIMEOUT_SINCE}, because some Celo facilitators answer only after the on-chain receipt. A paid request on XRPL waits{" "}
          {(L1_XRPL_PAID_TIMEOUT_MS / 1000).toString()} seconds, since {L1_XRPL_PAID_TIMEOUT_SINCE}, because some sellers answer only after the ledger settlement is confirmed. Since 2026-12-06 a separate run at{" "}
          {l1LongWaitScheduleLabel()} buys the listings on vet402&apos;s long-wait list, at most{" "}
          {L1_LONG_WAIT_MAX_PER_RUN.toString()} per run, and waits{" "}
          {(L1_LONG_WAIT_PAID_TIMEOUT_MS / 1000).toString()} seconds for the paid answer. A listing goes on that list
          only after its seller said, in a dispute or a re-test request, that its answer takes longer than{" "}
          {(L1_REQUEST_TIMEOUT_MS / 1000).toString()} seconds. The list is checked in at{" "}
          <code>src/lib/observatory/l1-long-wait-sellers.ts</code>. The unpaid requests on that run still wait{" "}
          {(L1_REQUEST_TIMEOUT_MS / 1000).toString()} seconds in total. A transfer that lands later is found by vet402&apos;s index of on-chain
          settlements if it falls between {LATE_SETTLEMENT_BACKDATE_MINUTES.toString()} minutes
          before and {LATE_SETTLEMENT_WINDOW_MINUTES.toString()} minutes after the attempt. On Stellar the
          on-chain read for late settlement looks from fifteen seconds before the attempt, using the ledger
          confirmed time. The index reads transfers
          to the receiving addresses in the catalog as it goes, so a transfer to an address that joined the catalog
          later is not in it; for such a row vet402 reads that payer&apos;s transfers to that address on-chain directly.
          When several purchases with the same payer, address and price have the same number of matching transfers
          in their windows, and no nonce was recorded (before 2026-09-04), each is linked to one of them in time
          order: every one of them was charged, and the re-read can check amount and payee, not which is which. The index
          and the re-read of each transaction ({REQUIRED_CONFIRMATIONS.toString()} confirmations on
          an EVM chain, {TEMPO_REQUIRED_CONFIRMATIONS.toString()} on Tempo) run later, on their own schedule. Until then a <code>2xx</code> or <code>4xx</code> with no receipt reads as no charge,
          not as a seller failure; once a transfer is linked, the row awaits verification, and after the
          re-read it reads as settled.
        </p>
        {/* 2026-09-21: 宣言クエリ（declared-input.ts の declaredRequestUrl・2026-09-20 に main へ）。
            上の宣言本文と同じ粒度・同じ節に置く。**どのチェーンで有効かは手書きしない**——
            許可リスト（OBSERVATORY_L1_DECLARED_QUERY_NETWORKS）で決まるので、「XRPL だけ」と
            書くと許可リストを増やした日に嘘になる。上限の数字は declared-input.ts の定数から描く。 */}
        <p className="doc-p">
          <strong>The same declaration also states the query.</strong> A listing that carries the
          Bazaar discovery extension declares query arguments as{" "}
          <code>extensions.bazaar.info.input.queryParams</code>, names with example values, and that
          declaration rides on the same <code>402</code> vet402 took the payment terms from. Since
          2026-09-20 the runner carries this behind a per-network allow-list: on a network that list
          names, the paid request appends to the listed URL those declared names the URL does not
          already carry, with the values the seller wrote. Nothing else is turned into a value, the
          schema&apos;s <code>required</code>, <code>enum</code>, <code>default</code> and{" "}
          <code>description</code> are not read for one, so a name the schema marks as required and
          the declaration leaves out goes unsent. A value that is not a string, a finite number or a
          boolean; an empty name; more than vet402&apos;s caps ({DECLARED_QUERY_MAX_PARAMS} names,{" "}
          {DECLARED_QUERY_MAX_BYTES / 1024}&nbsp;KB of appended query,{" "}
          {DECLARED_URL_MAX_BYTES / 1024}&nbsp;KB of URL); two declared names that collide; a host or
          a path that would move, any one of these and the declaration goes unused whole. A name the
          listed URL already carries is handled differently: the listing&apos;s own query stands, so
          that one name is dropped and the declaration&apos;s other pairs are still appended. In that case the
          declaration goes unused only when nothing is left to append. Names are folded before they
          are compared: trimmed, lower-cased, with spaces, dots and <code>[</code> turned into{" "}
          <code>_</code>, because a back end that reads query names case-insensitively, or folds them
          the way PHP does, would let a declared name overwrite one the listing published; against
          the listed URL a declared name is also tried cut at its first <code>[</code>.
        </p>
        <p className="doc-p">
          The row records <code>requestQuery</code>: <code>declared</code> when the pairs went out,{" "}
          <code>empty</code> when the seller declared none, and <code>refused</code> when a
          declaration was there and vet402 did not use it: its rules ruled it out, or the seller&apos;s
          retest request asked for the listed URL alone. The ledger export carries that record
          as the column <code>request_query</code>, from 2026-09-21. A blank cell means the row holds
          no record, a row on a network the allow-list does not name, a Tempo (MPP) row, a row that
          ended before a paid request went out, and rows before 2026-09-20, and the column alone
          does not separate those from one another. This page names no chain because the ledger
          already does. Within the window the export returns, the rows whose{" "}
          <code>request_query</code> is not blank are the networks this has been in effect on, and
          the <code>declared</code> ones are where pairs were actually appended; a window with no
          such row at all means it did not run on any network inside that window, and a
          response carrying <code>x-vet402-truncated: true</code> is missing its newest rows,
          which is where a lane that just started would show. A network can be on the allow-list
          and still show nothing but <code>empty</code> and <code>refused</code>, which says the
          sellers reached there declared no usable query, not that the runner was off.
        </p>
        <p className="doc-p">
          A <code>declared</code> row also carries <code>requestQuerySha256</code>, published as the
          column <code>request_query_sha256</code>: the SHA-256 of the appended pairs written as one
          form-urlencoded string, the appended pairs by themselves, in the declaration&apos;s own
          key order, except that an integer-like name sorts ahead of the rest in ascending order, by
          the rule JavaScript applies to object keys; a space as <code>+</code>; and no leading{" "}
          <code>?</code> or <code>&amp;</code>. What that hash supports is matching: whether two rows
          on the same endpoint appended the same pairs, or whether a fresh <code>402</code> still
          declares the same names and values. It covers the appended pairs alone, not the listed
          URL, the body, or which endpoint was bought, so two rows on different endpoints can
          carry one hash. It is not a way of hiding the query, the names and values are the
          seller&apos;s own, and the <code>402</code> that answered vet402&apos;s unpaid request is where they
          were read from. The row does not carry the string; that <code>402</code> is where to read
          it. The first unpaid
          request goes to the URL the catalog lists, because the declaration arrives with the{" "}
          <code>402</code> that answers it. When the request vet402 is about to pay for
          differs from that first one, vet402 now sends the same request once without a payment, reads the terms
          and the <code>resource.url</code> from the <code>402</code> that answers it, and checks the price,
          the asset, the network and the recipient again before it signs.
        </p>

        <h2 className="sec-head">
          <span className="sec-no">3.</span>
          <span>Publication gate</span>
        </h2>
        <p className="doc-p">
          A single failing probe is never published as <code>fail</code>: transient network
          conditions, including vet402&apos;s, are indistinguishable from a dead endpoint in one sample.
          The register shows <code>fail</code> only after{" "}
          <strong>{MIN_CONSECUTIVE_FAILS_TO_PUBLISH} consecutive failing probes</strong>; until
          then the published state is <code>unverified</code>. Every underlying probe, including
          single fails, remains visible in the endpoint&apos;s history with its evidence.
        </p>

        <h2 className="sec-head">
          <span className="sec-no">4.</span>
          <span>Delisting detection</span>
        </h2>
        <p className="doc-p">
          The Bazaar catalog is read in runs scheduled roughly two hours apart (00:05 UTC to 22:05 UTC). Each run
          continues from the page where the previous run stopped, so one full read of the catalog takes several runs.
          When a full read closes, the listings it saw and the catalog&apos;s own reported total are published as{" "}
          <code>latestSnapshot</code> (<code>fetchedCount</code> and <code>totalCount</code>). A read in which more than 5% of the pages could not be read is marked incomplete. A later incomplete run does not replace a complete snapshot of that day.
          The Bazaar fetch does not mark a listing delisted when a run stops before the end of the catalog, and a listing that is also in the Circle x402 discovery follows the same rule for the Bazaar side.{" "}
          {BAZAAR_RETIRED_410_METHODOLOGY_SENTENCE} The rules below apply
          to catalog absence on the MPP directory and the Circle x402 discovery. The MPP directory is fetched once a day, at 01:30 UTC.
          A listing that leaves the MPP directory is not judged delisted until the next complete 01:30 UTC fetch.
          The Circle x402 discovery is fetched at 01:30 UTC, on the same run. A listing that leaves the Circle x402 discovery is not judged delisted until the next complete fetch of that catalog.
          A key that another catalog still lists is not recorded as delisted. An incomplete fetch counts the keys in that fetch and the keys in each fetch since the previous complete fetch.
          An endpoint present on an earlier
          day and absent from a <strong>complete</strong> fetch is recorded as{" "}
          <code>delisted</code>, with the before/after values kept on the event, unless another catalog still lists that key. On any day
          vet402&apos;s own fetch is incomplete (vet402 stopped before the end of the catalog), no
          delisting judgements are made. A gap in vet402 data must never read as a disappearance in
          yours. For the MPP directory, the fetched count can sit below the catalog&apos;s reported total because duplicate keys are counted once. Reappearance is recorded as <code>relisted</code>. A fall in the
          catalog-reported 30-day call count of {Math.round(SETTLE_DROP_RATIO * 100)}% or more,
          from a base of at least {SETTLE_DROP_MIN_PREV_CALLS} calls, is recorded as{" "}
          <code>settle_drop</code>, a factual observation of the catalog&apos;s own telemetry,
          not a judgement.
        </p>

        <h2 className="sec-head">
          <span className="sec-no">5.</span>
          <span>What L0 cannot measure</span>
        </h2>
        <p className="doc-p">
          Without purchasing, vet402 cannot observe whether the endpoint actually delivers what it
          sells, the quality of what it returns, or settlement behaviour after payment. An
          endpoint with <code>L0: pass</code> has a standing payment wall, nothing more is
          claimed. L1 and L2 below cover settlement and conformance; L3, opinion on the quality of
          what is delivered, is not built and nothing on this site presents one.
        </p>

        <h2 className="sec-head">
          <span className="sec-no">6.</span>
          <span>What L1 measures</span>
        </h2>
        <p className="doc-p">
          An L1 purchase is a real transaction: one purchase per endpoint, at most once per{" "}
          {SWEEP_WINDOW_DAYS}-day window for the catalog at large, see the priority list below for
          the {PRIORITY_SELLER_HOSTS.length} hosts and up to {DYNAMIC_PRIORITY_TOP_N} listings bought from more often, and the paragraph after
          it for endpoints vet402 has already settled with {MATURE_SETTLED_MIN} times, targeting endpoints
          whose most recent L0 verdict is <code>pass</code>, prioritised by real observed demand
          (30-day payer and call counts reported by the catalog). Endpoints with no purchase row of any
          status go before endpoints vet402 has attempted before; within each group, ties on demand go to
          the one that has waited longest (no row yet: earliest in the catalog; attempted before: longest
          since vet402&apos;s last attempt of any status), then the lower internal id. Each purchase sends one unpaid request, or two when
          the declared body or query changes the request, to
          read the <code>402</code> challenge,
          then select a payment option and refuse to proceed unless every one of these holds:
          scheme <code>exact</code>, a network whose payer lane is switched on for that run (Base
          is on by default; each other lane sits behind its own flag, and the chains L1 has
          actually bought on are the rows of the by-chain table in the State of x402 report), that
          chain&apos;s pinned asset ({PINNED_ASSETS_WITH_ISSUER_TEXT}). The price
          matches what the catalog declared when the target was chosen. Any deviation (a
          different asset, a different chain, a higher price) is recorded as a refusal, never
          paid. A hard per-purchase ceiling ($0.25 since 2026-10-09, $1.00 before that; 337 signed rows in the ledger were above $0.25 when read on 2026-11-03) and a daily
          budget (${DAILY_BUDGET_USD}) are checked against a database ledger, not memory, before
          every signature, so a restart or a concurrent run cannot double-spend. A signed spend
          stays on the record whether or not the seller delivers. On {EIP3009_CHAINS_TEXT}
          the signature is an EIP-3009 authorization, and a signed EIP-3009 authorization is live
          money the moment it exists.
        </p>
        <p className="doc-p">
          <strong>Sellers without a track record.</strong> Since 2026-11-02 a seller has a track
          record once its payee or its registered domain has delivered purchases on at least{" "}
          {PROVEN_MIN_DELIVERED_DAYS} different UTC days, and the first of those is at least{" "}
          {PROVEN_MIN_AGE_DAYS} days old. A shared suffix where different owners cannot be told apart
          does not earn a track record as a domain. Until then a purchase from that seller is limited to $
          {UNPROVEN_PURCHASE_CAP_USD_DEFAULT.toFixed(2)}, and sellers without a track record share $
          {UNPROVEN_DAILY_CAP_USD_DEFAULT} per UTC day, inside the ${DAILY_BUDGET_USD} budget for that
          day. A listing above that price, or one whose declared price cannot be read, is not bought for now
          and gets no row: this is a limit on vet402&apos;s spending, not a finding about the seller. Purchases
          above $0.10 share ${OVER_DIME_DAILY_CAP_USD_DEFAULT} per UTC day, with or without a track
          record, on the same terms.
        </p>
        <p className="doc-p">
          <strong>Tempo (MPP).</strong> Tempo has no x402 wall. Services listed in the MPP directory
          (mpp.dev) answer <code>402</code> with a <code>WWW-Authenticate: Payment</code> challenge,           the Machine Payments Protocol (Stripe + Tempo). Since 2026-09-17 the catalog carries those
          endpoints under the source <code>mpp_directory</code>, and L0 records the challenge as
          dialect <code>mpp</code>: a pass requires a <code>tempo</code>/<code>charge</code> challenge
          on chain <code>eip155:4217</code>, in USDC.e, at the price the directory declared, naming a
          valid recipient (the directory lists no recipient; L0 learns it from the challenge). The
          Tempo payer ships behind its own flag; while that flag is on, Tempo purchases are made and
          Tempo settlements are re-read on-chain by a Tempo-specific verifier, and the count reached
          so far is the Tempo row of the by-chain table in the State of x402 report. The same
          ceilings apply (${MAX_PER_PURCHASE_USD.toFixed(2)} per
          purchase, the shared ${DAILY_BUDGET_USD} per UTC day, and a $2 per UTC day lane for Tempo)
          together with the same refusal funnel: anything other than a tempo/charge challenge on
          4217 in USDC.e, at the declared price, to the recipient L0 learned, is refused before the
          budget is reserved.
        </p>
        <MethodologyL1IdentityParagraph at={at} />
        <p className="doc-p">
          A seller retest whose URL adds a query is a different resource from the catalog listing, because
          resource_id keeps the query. The listing decision reads a purchase on another row when that row
          shares the same resource_id, payTo and network. Flag <code>DECISION_RETEST_EXAMPLE_QUERY</code> is
          off by default. While that flag is off, a retest purchase on a URL with an added query does not
          change the listing decision. While that flag is on, vet402 counts that retest purchase on the
          listing only when the extra query matches the stored declared example in name and value, method,
          network and payTo match, and the purchase is publicly visible. A seller-side failure on that
          example query then counts on the listing as well. Evidence for that purchase points at the retest
          row purchases page, whose resource URL includes the example query.
        </p>
        <p className="doc-p">
          <strong>The priority list, and why it exists.</strong> The{" "}
          {PRIORITY_SELLER_HOSTS.length} hosts named below are not on the{" "}
          {SWEEP_WINDOW_DAYS}-day window. They may be re-purchased once every{" "}
          {PRIORITY_SWEEP_WINDOW_DAYS === 1 ? "day" : `${PRIORITY_SWEEP_WINDOW_DAYS} days`}, and
          they are pinned to the head of candidate selection:{" "}
          {PRIORITY_SELLER_HOSTS.map((host, i) => (
            <span key={host}>
              {i > 0 ? ", " : ""}
              <code>{host}</code>
            </span>
          ))}
          . The reason is that a settle-through record is worth more as a series than as a single
          row, and the list was picked from independently reported demand rather than from vet402&apos;s own
          ledger (internal record of 2026-08-14). vet402 is not restating that third party&apos;s
          figure here. vet402 has not re-measured it, and vet402 cannot point you at a source you could
          check. What vet402 can point at is current demand, the per-endpoint 30-day call count the
          catalog reports, a column on the{" "}
          <Link href="/observatory" className="underline">
            register
          </Link>
          , which is the number to judge this list against.
          vet402 keeps these {PRIORITY_SELLER_HOSTS.length} hosts on the list so that their series is not cut,
          even where their current demand has fallen. In addition, since 2026-12-09 vet402 may re-purchase up to{" "}
          {DYNAMIC_PRIORITY_TOP_N} more listings once a day, in order of payers. Each one has at least{" "}
          {DYNAMIC_PRIORITY_MIN_PAYERS_30D} distinct payers over 30 days in the Bazaar catalog, shares a payTo
          address or a host with a listing vet402 has actually received a delivery from, and costs at most $
          {(Number(DYNAMIC_PRIORITY_MAX_PRICE_UNITS) / 1_000_000).toFixed(2)} per purchase. A seller can inflate
          its own payer count, so vet402 caps both the number of these listings and the price of each one.
          Two things this does <em>not</em> change: the measurement is the identical pipeline
          with the identical gates, and the result publishes exactly as anyone else&apos;s does,
          pass and fail alike. What differs is how often vet402 buys, and that is stated here rather
          than left for a reader to infer from the timestamps. Until 2026-09-04 this section said
          &ldquo;at most once per {SWEEP_WINDOW_DAYS}-day window&rdquo; with no exception named,
          which was false for these four.
        </p>
        <p className="doc-p">
          <strong>Reserved purchases in a date window.</strong> vet402 may reserve one paid test of a
          specific catalog listing between two UTC instants. The list is checked in at{" "}
          <code>{PINNED_PURCHASES_SOURCE}</code>; sellers cannot pay for or request an entry on it.
          Inside the window, and until the reserved count of settled purchases since the start is
          reached, that endpoint is placed first among L1 candidates. The per-purchase ceiling, the
          daily budget, the per-chain lanes, the reservation before signing and the stop switch apply
          unchanged, as for any other purchase.
        </p>
        <p className="doc-p">
          A listing that vet402 bought on another network is also bought on the listing&apos;s own network,
          within a fixed budget. For a Base catalog listing, that means a Base USDC payment when
          vet402 has a delivered purchase on another network in the last 30 days and no attempt on Base in the
          same 30 days.
        </p>
        <p className="doc-p">
          <strong>Seller requests and paid re-measures.</strong> Two other paths change when a listing is
          bought, and neither changes what is recorded. A seller can ask for a one-time re-purchase (free,
          from{" "}
          <TrackedLink href="/sellers/plan" event="seller_plan_click" props={{ target: "methodology" }} className="underline">
            /sellers/plan
          </TrackedLink>
          ). An accepted request is checked in at{" "}
          <code>src/lib/observatory/seller-retest-requests.ts</code> and bought once, in its own lane of the L1
          run, at most {SELLER_RETEST_MAX_PER_RUN.toString()} requests per run. Anyone can also pay{" "}
          {priorityRetestPriceLabel()} on Base for a priority re-measure of one listed endpoint
          {PRIORITY_RETEST_PAUSED ? " (paused for now: the endpoint answers 503 and takes no payment)" : ""}. A separate run,{" "}
          {priorityRetestScheduleLabel()} (UTC), probes that endpoint at L0 only to decide whether to buy (that L0 is not recorded and does not change
          a verdict either way, and the scheduled L0 runs keep checking the listing at their own times), then buys it at L1 through the same single-endpoint path as any other purchase, so
          the L0 gate (it buys only after a passing L0, and not when a scheduled L0 recorded since then did not pass), the exclusion of vet402&apos;s own endpoints, the
          daily budget and the per-seller limit apply unchanged. Only the sweep window is replaced by one
          purchase per paid request, and that purchase is never a blind one. Before it takes the payment,
          vet402 checks the same spending stop, daily budget, per-seller limit and candidate rules, and
          refuses without charging when one of them already blocks the purchase or cannot be read. A paid
          request is done only when a paid L1 attempt made for that request is recorded. With none within 24
          hours it closes as expired (or as refused, when the listing leaves the catalog or vet402 could not record or confirm the payment), and the operator returns the payment by hand within 7 days of the paid request (terms,
          section 17). Paying moves when vet402 measures. Paying does not buy a better verdict. The new
          purchase can move it either way.
        </p>
        <p className="doc-p">
          <strong>Endpoints already proved, and the daily intake limit.</strong> Once an endpoint
          has {MATURE_SETTLED_MIN} purchases vet402 re-reads on-chain and confirmed (<code>settled</code>
          {" "}- a seller claim vet402 has not verified does not count), its window widens from{" "}
          {SWEEP_WINDOW_DAYS} days to {MATURE_SWEEP_WINDOW_DAYS}. A fourth confirmed row on the same
          endpoint does not change what this site says about it, and the budget it would have taken
          goes to endpoints nobody has measured yet. These windows are for the regular sweep, and another run
          can buy a listing before its window ends. The priority hosts and listings above are exempt and stay on
          their{" "}
          {PRIORITY_SWEEP_WINDOW_DAYS === 1 ? "daily" : `${PRIORITY_SWEEP_WINDOW_DAYS}-day`} window,
          because there the series itself is the measurement. Separately, at most{" "}
          {FIRST_PURCHASE_DAILY_QUOTA} endpoints get their <em>first</em> purchase in any one UTC
          day: when the catalog grows in a single jump, first purchases would otherwise crowd repeat
          purchases out of the daily budget, and an endpoint held back is bought the next day rather
          than dropped. Neither rule removes anything from the catalog, from L0, or from the
          published ledger, only the interval changes.
        </p>
        <p className="doc-p">
          <strong>One row for each seller: the census.</strong> Since 2026-09-28, a seller on Base
          (a host name in the catalog, with the port ignored) that vet402 has not yet bought from at
          all, with no purchase row of any status on any of its endpoints, goes ahead of the demand
          order. vet402 buys from it once, using the listing whose catalog price is lowest among that
          seller&apos;s listings that name Base first and offer Base USDC (ties go to the lower
          internal id). That catalog price is the amount vet402 pays, because the payment is checked
          against it; a listing with no such price, or one above the per-purchase ceiling, is not
          picked. At most{" "}
          {CENSUS_PER_RUN} such sellers enter a single run, placed after the per-chain lanes and
          after the priority hosts above, so both keep their place at the head. The aim is
          that each seller has one row of its own on the published ledger, which it can look up
          and act on. Everything else stays as it was: the per-purchase ceiling, the daily budget,
          the per-chain lanes, the daily limit on first purchases, the reservation before signing
          and the stop switch all apply unchanged, and the result is published like any other
          purchase. After that one purchase, the seller is on the ordinary sweep.
        </p>
        <p className="doc-p">
          <strong>A second try when the failure was vet402&apos;s: the retest.</strong> Since 2026-09-28, a
          seller on Base whose most recent row failed for a reason on vet402&apos;s side is bought from once
          more, before any census entry and inside the same limits. Three reasons count as vet402&apos;s:
          vet402&apos;s payer wallet had run out of USDC (the rows held as <code>payer_unfunded</code>); a
          paid POST was refused with HTTP <code>400</code>, <code>415</code> or <code>422</code>{" "}
          before vet402 began sending the request body the seller declares, while the seller&apos;s
          current listing does declare one; or, on Base, a paid request was refused with{" "}
          <code>400</code> or <code>422</code> during the period before vet402 began adding the query
          parameters the seller declares there (2026-09-27), while the current listing declares
          query parameters (example values, or required names). Such a refusal from a listing
          that declares no body, or no query parameter, is
          not treated as vet402&apos;s, and neither is a settled row or any failure the seller&apos;s own
          answer explains. When the failure was the missing body or query, vet402 buys that same
          listing again, as long as it can still be
          bought; otherwise, and for an empty wallet, the listing is chosen as in the census: one per
          seller, the lowest catalog price that names Base first, within the per-purchase
          ceiling. The census and the retest share the {CENSUS_PER_RUN}-seller limit of a run.
          The aim is that no seller is judged, when this ledger is announced, on a failure it did
          not cause. The earlier row stays published; the new one is added after it.
        </p>
        <p className="doc-p">
          <strong>A fresh look at a missing-key mismatch.</strong> Since 2026-11-02, a listing that names
          Base first, whose latest delivery missed keys its own schema requires, and which vet402 last tried more than{" "}
          {RETEST_L2_STALE_AFTER_DAYS} days ago, is bought again, ahead of the census and inside the same limits. This
          re-buy comes back at most once per {RETEST_L2_STALE_AFTER_DAYS} days while the listing stays like this; the
          ordinary sweep can buy it sooner. The row is marked <code>retest</code>.
          vet402 buys that listing itself and not another listing of the same seller. A seller who fixed the response
          should not wait on the sweep to have it read again. The earlier row stays published.
        </p>
        <p className="doc-p">
          <strong>settled</strong>, <em>vet402 re-read the transaction on-chain</em> and found
          the transfer it paid for: from the vet402 payer, to the payee the catalog declares (on
          Tempo, the recipient L0 learned from the challenge), for
          the declared amount, in that chain&apos;s pinned settlement asset ({PINNED_ASSETS_WITH_ISSUER_TEXT}).
          Through Circle Gateway on Arc one batch transaction can settle many payments and there is no
          separate transfer to the payee: Circle&apos;s Gateway API names the batch for the
          purchase&apos;s nonce, and vet402 checks the buyer&apos;s debit in{" "}
          <a href="#gateway-batch" className="underline">
            that batch
          </a>
          . On Base that means an ERC-20{" "}
          <code>Transfer</code> log matching all four of those with at least{" "}
          {REQUIRED_CONFIRMATIONS.toString()} confirmations; on
          Solana it means the transaction is <code>finalized</code>, succeeded, and the
          USDC token-balance deltas in it show the payee&apos;s wallet receiving at least the
          declared amount while vet402&apos;s payer&apos;s wallet loses it, read from balances rather than
          from instructions, and only after the RPC&apos;s own genesis hash confirms vet402 is reading
          the cluster the purchase declared. <strong>settle_claimed</strong>, the seller returned a settlement
          receipt with a well-formed transaction id, and vet402 has not re-read it on-chain yet.{" "}
          <strong>settle_claim_refuted</strong>, vet402 re-reads it and that transfer is not there.{" "}
          <strong>settle_claimed_unverifiable</strong>, the id returned is not even well-formed
          for that chain. <strong>delivered_no_receipt</strong>, the seller returned{" "}
          <code>200</code> but the response carried no settlement receipt.{" "}
          <strong>settle_failed</strong>, no successful paid response came back at all.{" "}
          <strong>inconclusive</strong>, the paid request answered <code>4xx</code> (settled, or
          refused with no settlement receipt and not a <code>402</code>), or it answered{" "}
          <code>402</code> or <code>5xx</code> while vet402&apos;s own payer wallet was unfunded, so the judgement is held rather
          than counted against the seller (§2, the same principle as <code>path_template</code>);
          the row still publishes, it is simply out of the denominator for <code>delivered</code>{" "}
          and does not count toward a <code>BLOCK</code>. Every attempt, including
          refusals before any money moved, is visible on the endpoint&apos;s page with its
          evidence.
        </p>
        <p className="doc-p">
          <strong>l1_not_attempted</strong>, vet402 shows no paid attempt against that
          resource now, so what it sells is unverified rather than refuted. Since 2026-09-05 the
          runner can be stopped mid-batch by a runtime spending halt, and while that halt is
          on, nothing new is signed. So a decision document carries{" "}
          <code>spending_halted</code> beside its facts, and{" "}
          <code>facts.l1.last_attempt_at</code> says when vet402 last looked, a halted week and a
          quiet week are otherwise the same picture. When the gap is vet402&apos;s to explain,{" "}
          <code>not_attempted_reason</code> names it: <code>spending_halted</code>, or{" "}
          <code>no_eligible_accept</code> when the wall offered nothing machine-payable. vet402 does
          not write its own halt into the seller&apos;s record. The other ways an attempt
          ends before the signature, over cap, price mismatch, payee mismatch, leave the
          field null here and stay where they already are, one row per attempt in the
          public decision ledger.
        </p>
        <p className="doc-p">
          <strong>l1_inconclusive</strong>, since 2026-09-08, the neighbouring case: vet402 did
          sign, but each paid attempt is held as <code>inconclusive</code> (§2): a{" "}
          <code>4xx</code> vet402 attributes to vet402&apos;s own request shape, or a <code>402</code> or{" "}
          <code>5xx</code> while vet402&apos;s
          own payer wallet was unfunded, so there is no paid response to judge. Those rows are
          counted in <code>facts.l1.n_attempts</code> (and in <code>n_settled</code> when the
          payment settled), the same set the per-endpoint purchases route reports, and
          disclosed as <code>n_inconclusive</code>; the decision rules read conclusive
          attempts as <code>n_attempts − n_inconclusive</code>, so they do not count toward a
          BLOCK. Before that date the same rows were left out of <code>n_attempts</code>, and a
          seller with ten settled purchases was published as <code>l1_not_attempted</code>,           a gap in vet402&apos;s measurement, not evidence against the seller, and now named as such.
        </p>
        <p className="doc-p">
          <strong>settled comes at two evidence strengths, and both counts are published.</strong>{" "}
          Since 2026-09-04 12:00 UTC a purchase on {NONCE_BOUND_CHAINS_TEXT}
          stores a one-time value for that purchase (the EIP-3009 authorization nonce on{" "}
          {EIP3009_CHAINS_TEXT}, a memo written on Solana, the memo of a TIP-20 transfer on Tempo, the
          hash of the signed blob on XRPL) and the re-read matches that value. Those rows are
          published as <strong>nonce-bound</strong>: the re-read matched the one-time value stored
          for that purchase, so the transaction is the one for this purchase. Stellar is not in this count.
          The Stellar re-read checks payer, payee, amount and asset. Rows that settled before
          that timestamp, and Stellar rows, matched on payer, payee, amount and asset, and the re-read
          did not bind a one-time value. Those rows are published as <strong>amount + payee</strong>.
          A seller holding several catalog entries at the same price and the same payee could have
          answered with a transfer received earlier and passed that check.{" "}
          {l1Tiers && l1Tiers.settled > 0 ? (
            <>
              At the current reading, {l1Tiers.settledAmountPayeeOnly.toLocaleString()} of{" "}
              {l1Tiers.settled.toLocaleString()} settled rows are amount + payee and{" "}
              {l1Tiers.settledNonceBound.toLocaleString()} are nonce-bound.{" "}
            </>
          ) : null}
          The split is live at <code>/api/v1/observatory/state</code> as{" "}
          <code>l1.settledNonceBound</code> and <code>l1.settledAmountPayeeOnly</code>, which sum
          to <code>l1.settled</code>, and per chain in <code>l1.byChain</code>.{" "}
          <code>l1.byFacilitator</code> groups attempts, settled, delivered, and{" "}
          inconclusiveSettled by facilitator id read from each purchase row (Circle Gateway
          settlement source, XRPL network, Tempo/Stellar network). <code>unknown</code> is rows where
          the seller-side facilitator cannot be read from the row (including Solana), listed with an
          explicit count including zero.
        </p>
        <p className="doc-p">
          <strong>Why the older rows keep the label.</strong> Demoting them would assert
          something vet402 cannot show, that those transfers were not the ones bought, and vet402
          holds no evidence for that assertion. Refuting a seller on evidence vet402 does not have is
          a worse error than the one vet402 is disclosing here, so the count of{" "}
          <code>settled</code> is unchanged and the strength is stated beside it. One check
          does work retroactively: the settlement block time against the moment vet402 attempted
          the purchase. A transaction the seller had received earlier would sit far outside
          that band. On 2026-09-05 the 1,589 settled rows with a block time
          on record ran from 1 second before the attempt to 62 seconds after it, and none sat
          outside a -5/+15 minute window. That window is reported as{" "}
          <code>l1.settledTimeWindowOk</code>, with{" "}
          <code>l1.settledTimeWindowUnknown</code> for the rows whose block time vet402 does not
          hold. Those rows are neither inside nor outside it, and vet402 does not count them as either.
        </p>
        <p className="doc-p">
          <strong>Who named the transaction.</strong> On most <code>settled</code> rows the
          seller named it: the paid response carried a settlement receipt, and vet402 re-reads the
          transaction it pointed to. Some sellers settle and return no receipt, the paid
          request times out or answers an error, and the transfer lands anyway. Since
          2026-09-04 vet402&apos;s own index of on-chain settlements looks for that transfer: from vet402&apos;s
          payer, to the endpoint&apos;s payee, for the exact amount, between{" "}
          {LATE_SETTLEMENT_BACKDATE_MINUTES.toString()} minutes before the attempt and{" "}
          {LATE_SETTLEMENT_WINDOW_MINUTES.toString()} minutes after it. On Stellar the same read starts
          fifteen seconds before the attempt because the ledger stores confirmation time to the second. The
          index attaches a transfer only when it is not already tied to another purchase. Since 2026-09-19 it is attached to a row only when that row is its
          single candidate, and on XRPL only when it is the hash of the blob vet402 signed. Since
          2026-09-29, when two or more of vet402&apos;s rows on an EVM chain are candidates for the same
          transfer (the same payee and price a few seconds apart), vet402 reads the transaction&apos;s
          receipt and attach it to the one row whose signed authorization nonce it consumed, and
          to none if no single row matches. The row
          then goes through the same re-read as a seller&apos;s claim before it reads{" "}
          <code>settled</code>. The seller did not name that transaction; vet402 did, and the record
          says so: the ledger export carries <code>settlement_source</code> as{" "}
          <code>seller_claim</code>, <code>vet402_index</code> or{" "}
          <code>circle_gateway</code>, the endpoint page marks the row,
          and the count is live as <code>l1.settledLateLinked</code>{" "}
          (copies from the Keeta lane record and from the public delivery ledger of vet402-solana use{" "}
          <code>vet402_lane_record</code> and are not in that count).{" "}
          {l1Tiers && l1Tiers.settled > 0 ? (
            <>
              At the current reading, {l1Tiers.settledLateLinked.toLocaleString()} of{" "}
              {l1Tiers.settled.toLocaleString()} settled rows carry a transaction vet402&apos;s index
              attached.{" "}
            </>
          ) : null}
          When the re-read rejects a transaction vet402&apos;s index attached, the row goes back to what
          it was before, and the seller is not marked <code>settle_claim_refuted</code> for a
          match that was vet402&apos;s.
        </p>
        {/* 2026-09-29 敵対的監査 4 周目: spent_units は tx の無い行にも価格と同じ額が入り、「動いた額」と読まれていた。 */}
        <p className="doc-p">
          <strong>Signed is not moved.</strong> In the ledger export, <code>spent_units</code> is the
          amount vet402 signed for on an attempt , what vet402 put at stake , and a{" "}
          <code>settle_failed</code> row with no transaction carries the price there too. The amount
          vet402 confirmed on-chain is the column <code>confirmed_units</code> (since 2026-09-29):{" "}
          <code>spent_units</code> on a <code>settled</code> row, <code>0</code> on any other row,
          including a <code>settle_claimed</code> row still waiting for the re-read. A <code>0</code>{" "}
          there means vet402 holds no confirmed transfer for that row, not that vet402 showed none happened.
          The CSV response carries both definitions in its <code>x-vet402-column-notes</code> header.
          The column <code>l2_reading</code> (since 2026-09-29) is <code>l2_schema</code> read again with
          today&apos;s rules, the value the record page and the decision use; <code>l2_schema</code> keeps
          the value recorded at the time. The columns <code>response_sha256</code> and{" "}
          <code>response_bytes</code> (since 2026-11-24) are the SHA-256 and byte length of the paid response
          body vet402 read (the bytes as received, not the body text republished). Blank means the row holds
          no record; <code>0</code> on <code>response_bytes</code> means an empty body was read completely.
          Filled only when vet402 read the paid response body through to the end (not when the read hit the cap or
          stopped partway).
        </p>
        <p className="doc-p">
          <strong>Endpoints with a delivery (since 2026-11-26).</strong>{" "}
          <code>l1.endpointsDelivered</code> counts endpoints, active or not, with at least one delivered row.{" "}
          <code>l1.endpointsSettled</code> minus <code>l1.endpointsDelivered</code> counts endpoints where at least
          one payment settled and no paid request has come back delivered so far. That count includes endpoints
          whose settled rows are all held as inconclusive, so it is not a count of sellers at fault.
        </p>
        <p className="doc-p">
          <strong>Answer check (since 2026-11-17).</strong>{" "}
          <code>l1.answerCheck</code> on <code>/api/v1/observatory/state</code> counts settled purchases in the
          last 30 days whose stored body, challenge, and catalog declaration were already re-read offline
          into <code>raw_response_meta.answerCheck</code> (no new purchases, no new network).{" "}
          <code>checked</code> is rows with a recorded check; <code>match</code> and <code>mismatch</code> are
          outcomes where vet402 could judge the paid answer; <code>unknown</code> is everything else.{" "}
          <code>checkedShare</code> is <code>checked / settled</code> in that window.
          Since 2026-11-18, <code>shapeSame</code> and <code>shapeChanged</code> count undeclared listings whose
          stored body was compared to the first complete 2xx JSON on that endpoint (extra keys allowed; still not
          counted as <code>match</code>).{" "}
          Since 2026-12-08, the input echo check also reads the sent values back when the stored{" "}
          <code>402</code> has its object keys in a different order from the one vet402 received (the database
          stores JSON objects with their keys reordered): it tries key orders, nested ones included, up to 5,040
          for the declared body and up to 5,040 for the declared query, and uses the values only when the result has exactly the recorded{" "}
          <code>requestBodySha256</code> or <code>requestQuerySha256</code>. Rows in the 30-day window that were
          checked before that are checked again.
        </p>
        {/* 2026-09-29 監査 5 周目: 訂正ログの subject_id と export の行を結べなかった。 */}
        <p className="doc-p">
          <strong>Joining a correction to its row.</strong> The ledger export&apos;s column{" "}
          <code>purchase_id</code> (since 2026-09-29), is the purchase&apos;s id , a random
          UUID the database gives each attempt, carrying no payer, payee or amount. A row of the
          correction log about a purchase (<code>subject_type</code> <code>purchase</code> on{" "}
          <code>/api/v1/observatory/corrections</code>) carries the same value as its{" "}
          <code>subject_id</code>, so a ledger status change can be matched to the row it
          changed.
        </p>
        <p className="doc-p">
          <strong>settled is not delivered.</strong> <code>settled</code> is a statement about the
          money: vet402 confirmed the transfer on-chain. <code>delivered</code> is a statement about
          the answer: the attempt is <code>settled</code> <em>and</em> the paid request answered HTTP{" "}
          <code>2xx</code> other than <code>202 Accepted</code> with a non-empty body, or answered{" "}
          <code>202 Accepted</code> and vet402 later fetched its result and found the job complete with something other than
          status words in the answer (below). It does not show
          the content is what was paid for: a <code>200</code> with an error in its body can count as
          delivered, and L2 looks at the shape alone. A seller can take the payment and answer <code>400</code>, and that row
          is settled and not delivered. Both counts are published side by side on the endpoint
          page, on the register, in the badge, and at <code>/api/v1/observatory/state</code>
          (<code>l1.settled</code> and <code>l1.delivered</code>), so the difference between them
          is money that moved without a delivered response: a non-2xx answer (most often a <code>4xx</code> or{" "}
          <code>5xx</code>), a <code>202</code>, an empty body, or no recorded answer. Until 2026-09-04 just{" "}
          <code>settled</code> was published, which let an endpoint whose every paid request
          answered <code>400</code> read as a full settle-through record.
        </p>
        {/* 2026-12-08: 202・応答なしで結果を見届けていない払いと、202 の結果を後で取りに行った結果（async-result-public.ts・async-result-follow.ts）。 */}
        <p className="doc-p" id="result-unseen">
          <strong>Paid, result not seen.</strong> Two answers to a paid request leave vet402 without a result to judge: a{" "}
          <code>202 Accepted</code> (the seller took the job and will finish it later) and no HTTP answer before vet402
          stopped waiting. Since decision rules 2026-12-08.1 a settled row of either kind counts as neither delivered nor
          not delivered: <code>l1.settledResultUnseen</code> on <code>/api/v1/observatory/state</code> counts it,{" "}
          <code>l1.settledNotDelivered</code> leaves it out, and it does not count against the seller. A held row (a{" "}
          <code>4xx</code>) is not in it. <code>l1.settledResultUnseenByAnswer</code> splits it into{" "}
          <code>accepted202</code> and <code>noAnswer</code>. Since rules 2026-12-08.2 vet402 goes back for the result of a
          settled <code>202</code> whose body names a result URL on the listing&apos;s own host (https, port 443, no
          credentials), with a plain <code>GET</code> carrying no payment, at most {ASYNC_FOLLOW_MAX_ATTEMPTS} times,{" "}
          {ASYNC_FOLLOW_MIN_INTERVAL_HOURS} hours apart. A <code>202</code> counts as delivered only when the answer is JSON whose
          status says the job is complete. Only fetches made after rules 2026-12-08.2 took effect count. Since rules
          2026-12-09.1 the answer must also carry something other than status words, ids, timestamps and result URLs (
          {'{"status":"done"}'} alone is not a delivery), and L2 checks that answer against the catalog&apos;s output
          declaration and writes the reading to the row&apos;s <code>l2_schema</code>.{" "}
          <code>l1.asyncResultFollow</code> puts each settled <code>202</code> (<code>settledAccepted202</code>) in one of nine
          buckets: <code>delivered</code> (complete, counted in <code>l1.delivered</code>), <code>pending</code> (still
          processing), <code>unknown</code> (a <code>2xx</code> that reads as neither, says complete with nothing but status
          words in it, or says failed only inside a result object or next to a result), <code>failed</code> (the seller said
          failed or cancelled), <code>gone</code> (<code>404</code> or <code>410</code>, or an answer saying expired, error, timeout or not found), <code>error</code> (another{" "}
          <code>4xx</code> or a <code>5xx</code>), <code>refused</code> (the URL broke those rules, so vet402 did not fetch
          it), <code>unreachable</code> (timed out or no connection) and <code>not_followed</code> (not fetched yet, including
          a <code>202</code> whose body names no result URL). The buckets sum to <code>settledAccepted202</code>, and{" "}
          <code>settledAccepted202</code> minus <code>delivered</code> is <code>accepted202</code>. A{" "}
          <code>delivered</code> row leaves the unseen count; a <code>gone</code>, <code>failed</code> or{" "}
          <code>error</code> stays in the unseen count. Since rules 2026-12-09.1 a <code>failed</code>{" "}
          that is final (vet402 fetched the URL itself and the seller said failed or cancelled) is a failure on the seller&apos;s side on{" "}
          <code>/sellers</code> and in the decision when vet402 can show from the row that the failure was not its own
          (signed, terms recorded, funded, declared input sent), confirmed like any other seller-side failure on two
          different UTC days. {ASYNC_FINAL_FAILURE_CONDITION_TEXT}A row vet402 could not fetch (<code>refused</code>, <code>not_followed</code>), one it
          stopped fetching before a final answer (<code>pending</code>, <code>unknown</code>, <code>unreachable</code>,{" "}
          <code>error</code>), and a row bought from an unlisted wallet are never counted against the seller. A row with no HTTP answer names no
          result URL and is not fetched. The ledger export carries the same per row with{" "}
          <code>?include=async_result</code>: <code>result_unseen</code> (<code>true</code> or <code>false</code> on settled
          rows) and <code>async_result</code> (the bucket, on settled <code>202</code> rows).{" "}
          <code>?include=endpoint_id</code>: <code>endpoint_id</code> (the listing id for the purchase, same as{" "}
          <code>/observatory/e/&lt;id&gt;</code>).
        </p>
        <h3 className="doc-p font-semibold" id="delivery-values">
          Delivery values on settled rows (since 2026-11-15)
        </h3>
        <p className="doc-p">
          Beside the frozen ledger export at <code>/api/v1/observatory/export.csv</code>, vet402
          publishes <code>GET /api/v1/observatory/delivery.csv</code> for <code>settled</code> rows in
          the same <code>days</code> window. Each row gets exactly one of three delivery values, so the
          three counts sum to the rows in the file. The file stops at 50,000 rows and then sets{" "}
          <code>x-vet402-truncated</code> to <code>true</code>. <code>delivered</code> uses the same
          rule as <code>l1.delivered</code> on <code>/api/v1/observatory/state</code>. The counts are not
          expected to equal the state totals. State counts the whole ledger, not the{" "}
          <code>days</code> window. The two are cached on separate
          schedules. A correction can change a row between the two reads.
        </p>
        <p className="doc-p">{DELIVERY_CSV_WHOSE_PURCHASES}</p>
        <ul className="doc-ul">
          {(["delivered", "no_body_observed", "not_established"] as const).map((k) => (
            <li key={k}>
              <code>{k}</code>: {DELIVERY_VALUE_DEFINITIONS[k].replace(/^[^:]+:\s*/, "")}
            </li>
          ))}
        </ul>
        <p className="doc-p">
          Source for the three labels: {DELIVERY_VALUES_SOURCE_NOTE}. Raw columns on each row (
          <code>http_status_paid</code>, <code>body_bytes</code>, <code>payload_non_empty</code>, <code>held_reason</code>,{" "}
          <code>tx_hash</code>, <code>buyer</code>, <code>payer</code>) stay in the file so anyone can
          re-count. <code>observed_at</code> is the stored attempt time plus <code>latency_ms</code>,
          rounded up to the millisecond. <code>latency_ms</code> runs from the start of the purchase to
          the end of reading the paid response, or to the point where vet402 stopped reading a body
          over its size cap. The attempt time is stored partway through, so{" "}
          <code>observed_at</code> normally falls after that end. <code>observed_at</code> is blank
          when <code>latency_ms</code> is blank. <code>attempted_at</code> in this file is cut to the second, the same format
          as the ledger export. A row can change later when a settlement is corrected, and each such change
          is listed at <code>/api/v1/observatory/corrections</code>.
        </p>
        <p className="doc-p">{DELIVERY_CSV_BODY_BYTES_NOTE}</p>
        <ul className="doc-ul">
          {(["x-vet402-buyer", "x-vet402-as-of", "x-vet402-generated-at"] as const).map((h) => (
            <li key={h}>{DELIVERY_CSV_HEADER_NOTES[h]}</li>
          ))}
        </ul>
        <p className="doc-p">
          <strong>What changed on 2026-08-23, and what is still open.</strong> Until that date,{" "}
          <code>settled</code> meant only that the seller had asserted success in its own{" "}
          <code>PAYMENT-RESPONSE</code> header, vet402 published that assertion without ever
          re-reading the chain. It is now a measurement vet402 make: the definition of{" "}
          <code>settled</code> is &ldquo;vet402 confirmed it on-chain&rdquo;. The gap named here
          until 2026-09-04, L1 purchases ran on both Base and Solana, but Solana settlements were
          never re-read, so a Solana purchase reached <code>settle_claimed</code> and stayed there
         , is closed: <strong>Solana settlements are now re-read on-chain</strong> by a
          Solana-specific verifier, and a Solana purchase is promoted to <code>settled</code> only
          on the same evidence Base requires. What remains open is narrower and still worth naming:
          the re-read is chain-specific, because what binds a transfer to the signature vet402 holds
          differs by chain: on {EIP3009_CHAINS_TEXT} the EIP-3009 authorization nonce, on Solana a memo
          vet402 wrote, on Tempo the indexed memo of a TIP-20{" "}
          <code>TransferWithMemo</code>, on XRPL the hash of the blob vet402 signed (which is the
          transaction hash itself). Stellar is re-read for payer, payee, amount and asset, and is published
          as amount and payee. A purchase on a chain with no re-reader stays at{" "}
          <code>settle_claimed</code> rather than being promoted on evidence that re-read does not exist. When
          vet402&apos;s own RPC cannot answer, or reports a different cluster than the purchase declared, the
          row stays unverified rather than being called refuted. An instrument vet402 could not read
          is not a finding about the seller.
        </p>

        <h3 className="doc-p font-semibold" id="gateway-batch">
          Checking a Circle Gateway batch as the buyer
        </h3>
        <p className="doc-p">
          Circle Gateway can settle many x402 payments in one batch transaction, which keeps the
          onchain cost of each payment low. The tradeoff is that a buyer does not get a separate
          transaction for each payment. vet402 runs the check below on its own Gateway purchases,
          and a buyer can follow the same steps.
        </p>
        <p className="doc-p">
          First, keep the nonce of each payment authorization the buyer signs. The nonce is{" "}
          <code>authorization.nonce</code> in the payment payload. The Circle batching client
          passes that payload to hooks registered with <code>onAfterPaymentCreation</code>. The{" "}
          <code>transaction</code> field in the x402 settlement response is the Gateway transfer
          id, and the Arc hash comes from the next step.
        </p>
        <p className="doc-p">
          Second, ask the Circle Gateway API which batch transaction charged each nonce. For Arc
          mainnet (<code>eip155:5042</code>) the read is{" "}
          <code>GET https://gateway-api.circle.com/v1/x402/transfers?network=eip155:5042&amp;nonce=&lt;nonce&gt;</code>.
          On 2026-10-26 this read answered without an API key. A transfer whose status is{" "}
          <code>confirmed</code> or <code>completed</code> names the batch transaction in{" "}
          <code>txHash</code>. <code>received</code> and <code>batched</code> are earlier states,
          and <code>failed</code> means the transfer did not settle. Group the nonces by{" "}
          <code>txHash</code>. The sum for a batch adds the <code>value</code> of each
          authorization whose transfer names that batch.
        </p>
        <p className="doc-p">
          Third, read that transaction on Arc. Check that it succeeded and that it was sent to
          GatewayWallet <code>0x77777777dcc4d5a8b6e418fd04d8997ef11000ee</code>. vet402 decodes the
          calldata as <code>submitBatch(bytes, bytes)</code>, and the first argument as{" "}
          <code>((address depositor, int256 value)[], bytes32, uint32, address token, address wallet)</code>.
          This layout comes from vet402 decoding public transactions. The token is Arc USDC{" "}
          <code>0x3600000000000000000000000000000000000000</code>. The negative int256 balance
          change for the buyer is the amount the batch asked for. If the receipt has an{" "}
          <code>InsufficientBalance</code> event from GatewayWallet for the buyer and USDC, the
          amount actually taken is <code>available</code> plus <code>withdrawing</code> from that
          event, and that amount is the debit. The event is{" "}
          <code>InsufficientBalance(address token, address depositor, uint256 value, uint256 available, uint256 withdrawing)</code>,
          with <code>token</code> and <code>depositor</code> indexed. Otherwise the requested amount
          is the debit. This
          check assumes the buyer is not also paid in the same batch.
        </p>
        <p className="doc-p">
          vet402 calls the batch settled when the debit equals the sum. A smaller debit is
          refuted, because the Gateway API reports a charge that the batch did not take in full.
          A short buyer balance at settlement is one cause, and GatewayWallet records it in an{" "}
          <code>InsufficientBalance</code> event. A larger debit stays deferred, because the extra
          amount may be an authorization of the same buyer that this check has not read yet. A
          debit that cannot be read stays deferred.
        </p>
        <p className="doc-p">
          The signature time rule matters for an authorization whose Gateway record has not been
          read yet. vet402 holds back settled while such an authorization could sit in the batch.
          Signature time is <code>validAfter</code> plus 600 seconds, because the Circle batching
          client signs with <code>validAfter</code> set to the current second minus 600. vet402
          treats an authorization as outside a batch when its signature time is later than the
          block time minus 60 seconds. The debit comparison still applies, so an authorization
          that did enter the batch makes the debit larger and the batch stays deferred.
        </p>
        <p className="doc-p">
          Two public batch transactions on Arc are the worked examples, both for buyer{" "}
          <code>0xa65c4F0Ab6f61537D22a8E95b940E8bD634394fA</code>.{" "}
          <a
            href="https://explorer.arc.io/tx/0x3a78bad401267d8f0914878db7b15e81a27b44637330f619eefef863209d6616"
            className="underline"
            rel="noopener noreferrer"
            target="_blank"
          >
            <code>0x3a78bad401267d8f0914878db7b15e81a27b44637330f619eefef863209d6616</code>
          </a>{" "}
          debits that buyer 4.119 USDC for 50 authorizations. The calldata holds a single entry
          for the buyer, and its value is negative 4119000 in 6-decimal units.{" "}
          <a
            href="https://explorer.arc.io/tx/0x6ae70bf1ac146895b1d39342cbea49bb82037768e2b04dbc4109c2105ffc791c"
            className="underline"
            rel="noopener noreferrer"
            target="_blank"
          >
            <code>0x6ae70bf1ac146895b1d39342cbea49bb82037768e2b04dbc4109c2105ffc791c</code>
          </a>{" "}
          debits that buyer 3.214 USDC for 40 authorizations. The calldata holds a single entry
          for the buyer, and its value is negative 3214000 in 6-decimal units.
        </p>
        <p className="doc-p">
          On the seller side, one batch mixes this buyer with other buyers. A seller credit in
          that batch is a total across buyers.
        </p>

        <h2 className="sec-head">
          <span className="sec-no">7.</span>
          <span>What L2 measures</span>
        </h2>
        <p className="doc-p">
          L2 runs only when the paid request in the same purchase answered <code>2xx</code> other than{" "}
          <code>202 Accepted</code>. It is
          a minimal structural check, not a full JSON-Schema validation: the response must parse
          as JSON and carry the top-level keys the declaration vet402 uses marks as required, or the
          top-level keys of the output example when the 402 shows an example and the catalog also declares an output.
          vet402 uses the current 402 from the seller first and the catalog schema only when that
          402 declares no output. <strong>no_declaration</strong>: the listing&apos;s output schema gave
          vet402 nothing to check this response against (no schema, a schema with no required
          keys and no example properties, or example properties with a content type that
          is not JSON). An output example in the 402 (
          <code>extensions.bazaar.info.output.example</code>
          ) counts as a declaration. When the catalog also declares an output, vet402 looks for each top-level key of the example in the response. When it does not, vet402 checks that the response is a JSON object or array, and the record page reads match (no required keys). An example shows one answer and is not a required mark. {L2_EXAMPLE_KEYS_CONDITION_TEXT} It is never counted as a failed delivery.{" "}
          <strong>match</strong>: the response parses and each key the declaration marks as required is
          present. <strong>match (no required keys)</strong>: the declaration vet402 used marks no key as required, so vet402 checked that the response is a JSON object or array, not which keys it carries. <strong>mismatch</strong>: the body does
          not parse as JSON, is JSON but not an object or array, a required key or a top-level key of the output example in the 402 is missing, or the
          content type is not JSON despite declared required keys. <strong>not_checked</strong>: the paid request did not answer{" "}
          <code>2xx</code> other than <code>202 Accepted</code>, so there was nothing to check. L2 does not verify that the values are
          correct or that the content is any good, that judgement is L3, and L3 is not built.
        </p>
        <p className="doc-p">
          <strong>Ledger words and decision words.</strong> The ledger column{" "}
          <code>l2_schema</code> stores match, mismatch, no_declaration, or not_checked. The
          decision document and the facts document store conform, mismatch, undeclared, or
          not_checked. <code>conform</code> is written when the re-read L2 value (l2_reading) of the latest delivery is
          match. <code>mismatch</code> is written when that re-read value is mismatch. An older mismatch row with no recorded reason is re-read first, and a cut body reads not_checked.
          In the other cases the decision word is not_checked when the current declaration names
          output (a required key or an example property), or when the purchase row of the latest delivery recorded a declaration and its re-read value is not_checked, and undeclared when neither holds.{" "}
          {L2_SIBLING_DELIVERY_RULE_TEXT}
          The quickstart resource <code>https://api.exa.ai/search</code> is an example of where to read
          that resource&apos;s decision and its purchase rows. Read <code>facts.l2.status</code> on
          its decision and on its facts document, and <code>l2_schema</code> on its purchase rows.
        </p>

        <h3 className="doc-p font-semibold" id="erc8004">
          ERC-8004 matches
        </h3>
        <p className="doc-p">
          The <code>erc8004</code> object in the{" "}
          {/* API route, not a page: a plain anchor avoids an RSC prefetch that answers 400. */}
          {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
          <a href="/api/v1/observatory/state" className="underline">
            state API
          </a>{" "}
          counts exact address equality between the payTo of a vet402 purchase row and the owner
          of an agent in vet402&apos;s index of the ERC-8004 Identity Registry (or the
          agent&apos;s agentWallet, once that index holds rows). Addresses are compared in
          lowercase and nothing else is compared. The top-level counts are Base.{" "}
          <code>byChain</code> gives Base, Ethereum and BNB Chain each on its own, with the agents
          scanned, the agents matched and the block that chain&apos;s index has read to. A chain
          whose index cannot be read yet says <code>unavailable</code> with a reason and no counts. It
          does not cover similar names or the endpoints in an agent&apos;s registration file. A
          read that fails says <code>unavailable</code> and carries no counts. When{" "}
          <code>matchBinding</code> is present, <code>ownerOnlyPayTo</code> counts payTo that
          matched an owner but not an agentWallet, and <code>walletConfirmedPayTo</code> counts
          payTo that matched an agentWallet (the lower mis-binding risk).           The ledger export can carry an optional{" "}
          <code>erc8004_agent</code> column (since 2026-11-17) as the last column when requested with{" "}
          <code>?include=erc8004_agent</code>; it carries the CAIP agent id for that rule on each
          purchase row, empty when there is no match. The default export without that query keeps the
          frozen 21 columns. Off-chain feedback
          JSON for matched purchases is at{" "}
          <code>/api/v1/observatory/erc8004/feedback/&#123;purchase_id&#125;</code> (schema{" "}
          <code>ars-evidence/0.1</code>); weekly rollups at{" "}
          <code>/api/v1/observatory/erc8004/weekly/&#123;agentId&#125;?week=YYYY-Www</code>.
        </p>

        <h3 className="doc-p font-semibold" id="erc8004-attest">
          vet402 written ERC-8004 reputation (weekly)
        </h3>
        <p className="doc-p">
          On Base, vet402 may call <code>giveFeedback</code> on the ERC-8004 Reputation Registry once per ISO
          week for each matched agent whose payTo equals that agent&apos;s{" "}
          <code>agentWallet</code> (not owner-only matches until mis-binding rates are published).
          <code>tag1</code> is <code>successRate</code>, <code>tag2</code> is <code>vet402</code>,{" "}
          <code>valueDecimals</code> is 2, and <code>value</code> is the delivered rate times 100 as an integer
          (for example 85.50% is <code>8550</code>). The population is vet402 purchase rows in that UTC week
          with status <code>settled</code>. Rows held as <code>settled_4xx</code> (paid 4xx where vet402 may be
          at fault) are removed from the denominator, not scored against the seller. From week 2026-W50 (from 2026-12-07T00:00Z), settled rows
          whose paid request answered 202 Accepted or gave no HTTP answer (vet402 did not see the result) are also
          removed from the denominator, and the feedback JSON gives them outcome <code>result_unseen</code>; earlier
          weeks are unchanged so that their bytes still match a <code>feedbackHash</code> already on-chain. Agents with fewer than three
          settled rows in the week are skipped. <code>feedbackURI</code> points at the weekly rollup URL above;{" "}
          <code>feedbackHash</code> is the keccak256 of that JSON body (distinct from the response header{" "}
          <code>x-vet402-feedback-sha256</code>, which is SHA-256). Through week 2026-W46 the JSON lists each
          purchase&apos;s payment <code>tx_hash</code> in <code>transactions</code>; from 2026-W47 it also carries a
          representative top-level <code>proofOfPayment</code>. The writer wallet is fixed, must not be a vet402 purchase
          payer, and must not be the agent&apos;s owner or an approved operator. Seller replies use{" "}
          <code>appendResponse</code> on the registry. On-chain writes require operator approval and{" "}
          <code>ERC8004_ATTEST_ENABLED=1</code>; dry runs use <code>npm run erc8004:attest</code> without{" "}
          <code>--send</code>.
        </p>

        <h2 className="sec-head">
          <span className="sec-no">8.</span>
          <span>Fairness commitments</span>
        </h2>
        <p className="doc-p">
          vet402&apos;s own endpoints, when listed in the catalog, run through exactly the same
          measurement pipeline as everyone else&apos;s, and vet402&apos;s own rows are excluded
          from the aggregate rates, a verifier that grades itself is not a neutral party in its
          own numbers. What is <em>not</em> uniform is purchase frequency: the hosts in the
          priority list in section 6 are bought from more often than the rest of the catalog. The
          pipeline, the gates and the publication rules are identical for them; only the cadence
          differs, and the list is named there rather than left implicit. Three more paths in section 6
          change when a listing is bought: a seller&apos;s free request for a one-time re-purchase, a paid
          priority re-measure ({priorityRetestPriceLabel()}), and the long-wait run described in section 2. They
          use the same pipeline, gates and publication rules. No operator gets a different judgment, a
          suppressed result, or a softer word for the same finding, and that is what partners are told they cannot buy. These observatory pages publish facts with reason
          codes and timestamps; they do not publish composite scores, rankings, or evaluative
          language about any operator.
          Corrections follow the site-wide{" "}
          <Link href="/corrections" className="underline">
            corrections policy
          </Link>
          . These commitments and the others vet402 holds itself to are listed, each with its source, in the{" "}
          <Link href="/integrity" className="underline">
            Integrity Terms
          </Link>
          .
        </p>

        <h3 className="doc-p font-semibold" id="measurement-payers">
          Other measurement services
        </h3>
        <p className="doc-p">
          <code>settlement_30d_real</code> counts indexed settlements whose <code>wash_flag</code> is{" "}
          <code>none</code>. A payer that vet402 pays from stays <code>test</code> and is published as{" "}
          <code>settlement_30d_test</code>. A payer on the list below is stored as <code>wash_flag</code>{" "}
          <code>measurement</code> and published as <code>settlement_30d_measurement</code>. Both leave{" "}
          <code>settlement_30d_real</code>, and both leave the <code>wash_dominated</code> denominator.
          The denominator is raw minus test minus measurement. A payer is listed when the public page
          of that service describes the work as measurement or inspection, and a seller report names the
          address. A generic User-Agent, with no such page, does not put an address on this list.
          Crosspeel says the wallet that pays for probes is rotated between runs, so this row is the
          address named in the seller report together with that page. A later wallet is a separate row
          when a page of the same kind names it. Rows already in the index take the new flag when the
          backfill for this list runs. The first run moved 1,632 payments in 840 rows of the per-day rollup on 2026-10-24. On the buyer side, the purchases a listed service makes still count
          in the 30-day history of that service, because they are real payments it made.
        </p>
        <TableScroll label="Measurement payers">
          <table className="fact-table">
            <caption className="sr-only">Payers listed as other measurement services</caption>
            <thead>
              <tr>
                <th scope="col">Name</th>
                <th scope="col">Chain</th>
                <th scope="col">Address</th>
                <th scope="col">Source</th>
                <th scope="col">Added</th>
                <th scope="col">Basis</th>
              </tr>
            </thead>
            <tbody>
              {MEASUREMENT_PAYERS.map((p) => (
                <tr key={p.payerId}>
                  <td>{p.name}</td>
                  <td>
                    <code>{p.chain}</code>
                  </td>
                  <td>
                    <code>{p.address}</code>
                  </td>
                  <td>
                    <a href={p.sourceUrl} className="underline" rel="noopener noreferrer" target="_blank">
                      {p.sourceUrl}
                    </a>
                  </td>
                  <td>{p.addedOn}</td>
                  <td>
                    {p.basis} <q>{p.sourceQuote}</q>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroll>

        <h3 className="doc-p font-semibold" id="seller-declared-wallets">
          Wallets a seller declared as its own
        </h3>
        <p className="doc-p">
          A seller can pay its own listing from a wallet of its own, for example to test it. Such a payment is
          stored as <code>wash_flag</code> <code>self_deal</code> when the seller tells vet402 that the paying
          wallet belongs to the seller. It then leaves <code>settlement_30d_real</code> and is counted in the
          census as <code>wash.self_deal</code>. Each row below is one payer and one payee. Payments from the same
          wallet to a different payee keep their own flag. Rows already in the index take the new flag when the
          backfill for this list runs.
        </p>
        <TableScroll label="Seller declared wallets">
          <table className="fact-table">
            <caption className="sr-only">Payer wallets a seller declared as its own</caption>
            <thead>
              <tr>
                <th scope="col">Name</th>
                <th scope="col">Chain</th>
                <th scope="col">Payer</th>
                <th scope="col">Payee</th>
                <th scope="col">Source</th>
                <th scope="col">Added</th>
              </tr>
            </thead>
            <tbody>
              {SELLER_DECLARED_WALLETS.map((w) => (
                <tr key={`${w.payerId}>${w.payeeId}`}>
                  <td>{w.name}</td>
                  <td>
                    <code>{w.chain}</code>
                  </td>
                  <td>
                    <code>{w.payer}</code>
                  </td>
                  <td>
                    <code>{w.payee}</code>
                  </td>
                  <td>{w.publicSource}</td>
                  <td>{w.addedOn}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroll>

        <h2 className="sec-head">
          <span className="sec-no">9.</span>
          <span>Reuse and citation</span>
        </h2>
        <p className="doc-p">
          The measurements on these pages, including the aggregate JSON at{" "}
          <code>/api/v1/observatory/state</code>, the daily series at{" "}
          <code>/api/v1/observatory/history</code>, the purchase ledger at{" "}
          <code>/api/v1/observatory/export.csv</code>, the L0 export at{" "}
          <code>/api/v1/observatory/l0/export.csv</code>, the sellers export at{" "}
          <code>/api/v1/sellers/export.csv</code>, and the figures rendered on <code>/impact</code>, are published under{" "}
          <a
            href="https://creativecommons.org/licenses/by/4.0/"
            className="underline"
            rel="license noopener noreferrer"
            target="_blank"
          >
            CC BY 4.0
          </a>
          . Redistribute them, chart them, put them in a paper or a grant memo, commercially or
          not; the one condition is that the source is named. The code is MIT, in the repository.
          No permission is needed and none is granted selectively: an operator whose numbers these
          are may reuse them on exactly the same terms as anyone measuring vet402.
        </p>
        <h3 className="doc-p font-semibold" id="anchors">
          Anchors on Base
        </h3>
        <p className="doc-p">
          Each sealed day&apos;s root is written to Base as a 0 ETH self-send from one signer, with
          calldata <code>vet402-anchor:v1:&lt;day&gt;:&lt;root&gt;</code>. Since 2026-12-07 the calldata also ends
          with <code>:{ANCHOR_COMMITMENTS_TAG}:&lt;sha256&gt;</code>, the fingerprint of the{" "}
          <Link href="/commitments" className="underline">
            commitments
          </Link>{" "}
          document. A transaction without it reads as the same v1 format. On 2026-11-24 the roots of all
          101 days sealed from 2026-08-14 to 2026-11-22 were written this way, and each new day is
          written within an hour of being sealed. A root that changes after its anchor no longer
          matches Base. <code>/api/v1/observatory/anchors</code> lists each day&apos;s transaction with a
          one-line <code>cast</code> command that prints its calldata. Sealing bytes are kept from
          2026-11-23. For earlier days they are kept only where the current rows recomputed to
          the stored root.{" "}
          <code>/api/v1/observatory/anchors/day?day=YYYY-MM-DD&amp;view=current</code> recomputes a day
          from the current rows and reports a mismatch if there is one. When vet402 issues signed
          purchase receipts on a day, that day&apos;s bytes carry one line{" "}
          <code>purchase-receipt:v1:&lt;receipt_sha256&gt;</code> per receipt (
          <Link href="/docs/receipts" className="underline">
            /docs/receipts
          </Link>
          ). For a day before {MERKLE_ROOT_LINE_FROM_DAY}, those lines end the bytes. From{" "}
          {MERKLE_ROOT_LINE_FROM_DAY}, a day with receipts ends with one more line,{" "}
          <code>{MERKLE_ROOT_LINE_PREFIX}&lt;root&gt;</code>, the Merkle root of that day&apos;s receipts.
        </p>
        <p className="doc-p">
          vet402 seals a UTC day at 10:30 UTC on the next day. Until then, a receipt of that day carries its Ed25519
          signature alone.
        </p>
        {dailyRecordKeys.length > 0 ? (
          <>
            <h3 className="doc-p font-semibold" id="daily-record-signature">
              Signature over a sealed day (ML-DSA-65)
            </h3>
            <p className="doc-p">
              After a UTC day is sealed, vet402 signs that day once with ML-DSA-65 (FIPS 204) over a canonical JSON message at{" "}
              <code>/api/v1/observatory/anchors/signature?day=YYYY-MM-DD</code>. The message binds{" "}
              <code>day</code>, <code>root_hash</code>, <code>prev_root</code>, the receipt Merkle{" "}
              <code>merkle_root</code>, <code>leaf_count</code>, and whether that root appeared on the{" "}
              sealed bytes. Public keys live at{" "}
              <code>/.well-known/vet402-daily-record-keys.json</code> (not mixed into{" "}
              <code>/.well-known/vet402-keys.json</code>).
              To check one receipt, fetch its proof, rebuild the day root from{" "}
              <code>/api/v1/observatory/anchors/day</code>, and verify the ML-DSA signature with{" "}
              <code>npx tsx cli/verify-proof.ts</code> and <code>--daily-key-file</code> (Node 24.7 or
              newer).
            </p>
          </>
        ) : null}
        <p className="doc-p">
          Every number here moves, so a measurement without its retrieval date is not a
          measurement. Cite it as:{" "}
          <code>{citeAs("observatory", `${SITE_URL}/api/v1/observatory/state`)}</code>{" "}
          The JSON carries <code>license</code>, <code>licenseUrl</code>, <code>retrievedAt</code>{" "}
          and <code>cite</code> in the response body, and the CSV, which has nowhere to put a
          comment, carries <code>x-vet402-license</code>, <code>x-vet402-retrieved-at</code>,{" "}
          <code>x-vet402-rows</code>, <code>x-vet402-window-days</code> and a <code>Link</code>{" "}
          header pointing at the licence and at this page. A file that ends up on someone
          else&apos;s disk still knows where it came from.{" "}
          <code>/api/v1/observatory/export.csv</code> defaults to the last 90 days;{" "}
          <code>?days=</code> accepts 1 through 366.{" "}
          <code>/api/v1/observatory/state</code> counts all time. To recount from the CSV, pass{" "}
          <code>days</code> and read <code>x-vet402-window-days</code> on the response.
        </p>
        <p className="doc-p">
          Dated copies of the purchase ledger, the aggregate JSON and the daily series are kept at{" "}
          <a href={OBSERVATORY_SNAPSHOT_REPO_URL} className="underline" rel="noopener noreferrer" target="_blank">
            github.com/vet402/vet402-observatory-data
          </a>{" "}
          and archived on Zenodo, so a figure can be checked against the file it came from. The DOI{" "}
          <a href={OBSERVATORY_SNAPSHOT_CONCEPT_DOI_URL} className="underline" rel="noopener noreferrer" target="_blank">
            10.5281/zenodo.24195171
          </a>{" "}
          resolves to the latest snapshot. A new dated copy is published every Monday by an
          automated job. Each copy is tagged and released on GitHub so Zenodo can archive it. Each snapshot also has its own DOI, listed in the
          repository&apos;s README and <code>CITATION.cff</code>.
        </p>
        <p className="doc-p">
          Purchase rows are ordered by <code>attempted_at</code>. A published row can change
          later. A settlement re-read can confirm the transfer or withdraw the claim. Before that
          re-read, the settlements index can set the status to <code>settle_claimed</code>. The rows
          it can move are <code>delivered_no_receipt</code>, <code>settle_failed</code>,{" "}
          <code>settle_claimed_unverifiable</code>, and a <code>request_error</code> row that
          carries an authorization nonce. That status change is written in one database statement
          and appears at{" "}
          <Link href="/corrections" className="underline">
            /corrections
          </Link>{" "}
          as a ledger status change (<code>settlement_backfill</code>). It is not counted in the
          correction count. A <code>request_error</code> row sits outside the file. The index brings it in by
          setting <code>settle_claimed</code>. If the re-read sends that row back to{" "}
          <code>request_error</code>, the next file leaves it out. The export also omits{" "}
          <code>budget_denied</code>, <code>halted</code>, and <code>in_flight</code>. A later
          download with a wider <code>?days=</code> window returns the rows the export still
          includes from that window, with status as it stands at retrieval. The query accepts a
          day count from 1 to 366, written without a leading zero. A digit string of 1 to 9 digits
          that is not a count from 1 to 366 written without a leading zero answers 308 and points
          at the count inside that range. A longer digit string, and a value that is not a digit
          string, answers 400. To line the file up with{" "}
          <code>l1.attempts</code> on <code>/api/v1/observatory/state</code>, count rows whose
          status is <code>settled</code>, <code>settle_failed</code>,{" "}
          <code>delivered_no_receipt</code>, <code>settle_claimed_unverifiable</code>,{" "}
          <code>settle_claimed</code>, or <code>settle_claim_refuted</code>.{" "}
          <code>l1.attempts</code> counts those statuses over the whole ledger, with no day window.
          The count of those statuses in the file matches it when{" "}
          <code>x-vet402-truncated</code> is false, the window reaches the oldest such row, and no
          purchase in that count is missing its endpoint row. When the oldest such row is more than
          366 days before retrieval, the file does not contain it, so the counts can differ while{" "}
          <code>x-vet402-truncated</code> is false. Rows in other statuses sit outside{" "}
          <code>l1.attempts</code>. Rows are
          capped at 50,000 per request and the cap is declared in{" "}
          <code>x-vet402-truncated</code> rather than passed off as the whole ledger. If vet402 gets a
          number wrong vet402 corrects it in public under the{" "}
          <Link href="/corrections" className="underline">
            corrections policy
          </Link>{" "}
         , the licence is not conditioned on the number being flattering to vet402.
        </p>

        {/* 2026-09-05 ETHOnline / WINDOW_PLAN §2 #3: evidence 行の source を
            散文でも展開する（語彙の定義だけが独り歩きしないように）。 */}
        <p className="doc-p">
          <strong>Where a piece of evidence came from.</strong> Each row in an{" "}
          <code>evidence[]</code> array names its own source, because a decision document can
          carry observations from two different ledgers.{" "}
          <code>evidence.source=vet402</code> is vet402&apos;s own record: a probe vet402 ran, a purchase vet402
          paid for, a schema check on what came back. <code>evidence.source=subgraph</code> is
          The Graph&rsquo;s x402 subgraph, read by the caller with their own Graph Gateway API
          key rather than proxied through vet402; that row carries the <code>subgraphId</code>, the{" "}
          <code>block.number</code> and <code>deployment</code> it was read at, and the{" "}
          <code>queriedAt</code> timestamp, so a reader can tell live index data apart from a
          static snapshot. A caller can ask for <code>evidence.source=both</code> and be refused
          if either source cannot be read , but no single row wears that label, because the
          two sources count different things and adding them would produce a number that means
          nothing. vet402&apos;s engine and the subgraph can disagree about the same wallet. The rows stay
          apart so a reader sees the disagreement instead of an average of it.
        </p>

        {/* 2026-09-07 ETHOnline / WINDOW_PLAN §16.3: /decision が呼び手の policy を当てて返す語を
            散文でも展開する（語彙の定義だけが独り歩きしないように）。 */}
        <p className="doc-p">
          <strong>The caller&apos;s rule, applied next to vet402&apos;s.</strong> A decision can also carry a{" "}
          <code>caller_policy</code> block when the caller names what the 402 asks (
          <code>amount_usd</code>), a ceiling (<code>max_per_tx_usd</code>) or a floor on vet402&apos;s
          delivered L1 purchases (<code>min_l1_deliveries</code>). The server applies that rule in
          the same order and the same words as the <code>payOrRefuse</code> SDK:{" "}
          <code>price_above_ceiling</code> when the price is above the ceiling,{" "}
          <code>evidence_unavailable</code> when the decision is degraded,{" "}
          <code>payee_recommendation_block</code> when vet402&apos;s recommendation is BLOCK,{" "}
          <code>payee_recommendation_not_allow</code> when it is a WARN and the caller did not waive
          it (<code>require_vet402_allow</code> defaults to true, as in the SDK; waiving needs a floor
          in its place), and <code>insufficient_delivery_evidence</code> when vet402&apos;s ledger has fewer
          deliveries than the floor. The block sits beside <code>recommendation</code> and never
          rewrites it: a WARN stays a WARN, and a floor never lifts a BLOCK. What the server did not check is listed in{" "}
          <code>not_evaluated</code> , always the subgraph floor, because The Graph is read
          only with the caller&rsquo;s own key.
        </p>

        <h3 className="doc-p font-semibold" id="find-ranking">
          How alternatives are ranked
        </h3>
        <p className="doc-p">
          A pasted URL and a job in plain words use the same match. Use words come from the job, or
          from the path of the pasted URL. query_terms lists those words in the order they appear. A
          query of one word is read the same way. A job names an action, an object, or both.
          Actions are search, convert, translate, scrape, draw and generate. draw and generate are the
          same action. Objects are image, weather, and the phrase token price. article and text count
          only when the job also names an action. png, webp, jpg, jpeg, gif, svg and avif count as image.
          searching counts as search. converting and converter count as convert. translating, translator
          and translated count as translate. scraping and scraper count as scrape. drawing counts as draw.
          generating and generator count as generate. articles count as article. texts count as text.
          Other words are left out unless they name a listed use. {FIND_USES_RULE} A listing matches
          an action when that word is a path segment, or when the description uses it as a verb or names
          that action. A past participle placed before a noun, such as scraped pages, does not count.
          Words inside double quotes do not count. A listing matches an object when that word is a path
          segment, or when the description uses it as a noun. When the job names an action and an object,
          a listing must match both. A listing that matches only one is left out. When the job names
          only an action or only an object, a listing must match that one. Order is that fit, then the 95% Wilson lower
          bound on the delivered share, then deliveries, then the latest paid test. A path match ranks
          above a description-only match. Each needs at least one vet402 paid test in the last 30 days
          and a delivered rate of at least 80%. The delivered rate here is deliveries over paid tests
          minus those whose result vet402 did not see (a settled paid request that answered 202 Accepted
          or gave no HTTP answer, returned as result_unseen_30d). The pasted URL is left out. A listing that GET
          /api/v1/check answers BLOCK for is left out and counted in excluded_block. Listings with WARN come
          after the ones with ALLOW. check holds that answer for each row. vet402 checks the first
          candidates up to the limit, three more when one of them is not ALLOW, and reads up to two more times
          when a BLOCK leaves the top. Candidates that
          were checked and not shown are counted in checked_not_shown. At most
          three are returned. rank is that
          order, starting at 1. next is the rank to call when the one before it does not deliver, and is
          null on the last. call_with names the HTTP method and URL, and an example query or body when one
          is recorded. Listings with no vet402 paid test do
          not appear as alternatives. The term matches listings that already have a paid test in the
          window. The description is the
          seller&apos;s text. The price is the listing price. The catalog rows carry no tags, so tags are
          not used. GET /api/v1/find returns one sentence of this rule, and the full text with explain=1. Responses name
          rate_formula (v1.1-wilson95 since rules 2026-12-08.1) and rules_version (rulesVersionAt at read time) so the ranking
          formula and verdict rules are traceable.
        </p>

        {/* 2026-09-05 AEO: 語彙の正典は src/lib/observatory/vocabulary.ts。
            この節と DefinedTermSet JSON-LD は同じ配列から出る。上の §1–§7 は
            同じ語を散文で展開したもので、矛盾したらどちらかではなく両方直す。 */}
        <h2 className="sec-head" id="vocabulary">
          <span className="sec-no">10.</span>
          <span>Definitions, one line each</span>
        </h2>
        <p className="doc-p">
          The sections above define these words in context. This index states each of them once, in
          a single sentence, so a reader, or a machine reading this page, can take one definition
          without reconstructing it from a paragraph. The same list is published as structured data
          on this page and in <code>/llms-full.txt</code>.
        </p>
        <MethodologyVocabularyFold termCount={OBSERVATORY_VOCABULARY.length} />
      </article>
    </main>
  );
}
