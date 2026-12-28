import { EIP3009_CHAINS_TEXT, PINNED_ASSETS_WITH_ISSUER_TEXT } from "@/lib/observatory/settlement-assets";
import { NextRequest } from "next/server";
import { signedJson } from "@/lib/signing/response-signature";
import { rejectUnknownQuery } from "@/lib/api/export-guard";
import { getClientIp } from "@/lib/api/client-ip";
import {
  consumeIpRateLimit,
  ipRateLimitHeaders,
  sharedCacheRateLimitHeaders,
} from "@/lib/api/ip-rate-limit";
import { readStateAggregates } from "@/lib/observatory/state-reads";
import { MEASUREMENT_AGE_DEFINITION } from "@/lib/observatory/measurement-age";
import { validateL1SettledTwoTier } from "@/lib/observatory/settled-two-tier";
import { readAdoption, type Adoption } from "@/lib/observatory/adoption";
import { readPublicClientUsage } from "@/lib/api/client-usage-public";
import { sellerEdgePublicOverhead } from "@/lib/seller-edge/public-overhead";
import { deliveredRates } from "@/lib/observatory/delivered-rates";
import { isSpendingHalted } from "@/lib/observatory/kill-switch";
import { readPriorityRetestClosedUnmet, type PriorityRetestClosedUnmet } from "@/lib/observatory/priority-retest";
import { getDb } from "@/lib/db/client";
import { ERC8004_ABOUT, getErc8004MatchCached } from "@/lib/observatory/erc8004-match";
import { citeAs } from "@/lib/seo";
import { SITE_URL } from "@/lib/site-url";
import { publicCatalogSnapshots } from "@/lib/observatory/catalog-snapshot-status";
import { CATALOG_SOURCES_NOT_READ } from "@/lib/observatory/listing-sources";
import { getSettlementIndexCached } from "@/lib/observatory/settlement-index-status";
import { withNoindex } from "@/lib/api/public-read-robots";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";
import { mergePublicReadCorsHeaders, publicReadOptionsResponse } from "@/lib/api/public-read-cors";

/**
 * GET /api/v1/observatory/state — "State of x402", as data.
 *
 * Key-less machine-readable twin of the /observatory/state page: the same
 * aggregate L0/L1 measurements a human reads there, computed by the same
 * readers so the two can never disagree. Facts only — counts with their
 * denominators, no composite score, no evaluative language.
 *
 * Exists so any consumer (a dashboard, an LLM answering "how healthy is
 * x402", the weekly distribution post generator) reads the numbers from one
 * canonical source instead of scraping the HTML table. IP-rate-limited and
 * CDN-cached like the other key-less public paths.
 */

const RL_LIMIT = 30;
const RL_WINDOW_MS = 60_000;
const ADOPTION_BUDGET_MS = 1_500;
const SETTLEMENT_INDEX_BUDGET_MS = 2_000;
const PRIORITY_RETEST_READ_BUDGET_MS = 1_500;

const COVERAGE7D_DEFINITION =
  "Endpoints whose catalog record is active and that have an L0 check in the last 7 days, divided by endpoints whose catalog record is active. Operator endpoints and endpoints with source seller_retest_request, vet402_evm_lane, vet402_keeta_lane, or vet402_delivery_ledger are left out of both counts. This is the same definition as the 22.4% read on 2026-11-08.";

const CATALOG_SNAPSHOTS_DISCLAIMER_SUFFIX =
  " catalogSnapshots also lists the PayAI facilitator discovery, Blocky402 Hedera testnet listings, and Rail402 Stellar testnet rows from the mainnet Rail402 feed, counted for comparison only. Those snapshot-only listings are outside the measured population (no L0 check, no purchase). Stellar mainnet rows from Rail402 are in the measured population like other catalogs. A source whose read failed shows status fetch_failed with null counts in place of 0. catalogSourcesNotRead lists catalogs vet402 does not read, with the reason.";

// 2026-09-02 監査: 静的化された route handler が prerender から古い判定を返すのを防ぐ（09c1fa0 と同じ欠陥）。
export const dynamic = "force-dynamic";

// erc8004.about の文は src/lib/observatory/erc8004-match.ts の ERC8004_ABOUT（2026-11-10・要件 3.10 で移した）。

export async function GET(request: NextRequest) {
  const ip = getClientIp(request) ?? "unknown";
  const limited = await consumeIpRateLimit(`observatory-state:${ip}`, RL_LIMIT, RL_WINDOW_MS);
  const perCaller = withNoindex(mergePublicReadCorsHeaders(ipRateLimitHeaders(limited)));
  const shared = withNoindex(sharedCacheRateLimitHeaders(limited));
  if (!limited.allowed) {
    return signedJson(request, { error: "rate_limited" }, { status: 429, headers: perCaller });
  }

  const badQuery = rejectUnknownQuery(request.nextUrl.searchParams, [], perCaller, { path: "/api/v1/observatory/state" });
  if (badQuery) return badQuery;

  try {
    // 2026-11-08: the same shared data cache the HTML pages read (state-reads.ts).
    const [{ stats, byChain, chainScope, coverage, measurementAge, retrievedAt }, halt, erc8004, adoption, publicApiUsage, settlementIndex, priorityRetestClosedUnmet] =
      await Promise.all([
      readStateAggregates(),
      // 集計とは別に、毎回読み直す。ObservatoryStats に入れると公開頁側の
      // 300 秒の読み取りキャッシュに載り、止めた直後の 5 分間「止めていない」と
      // 表示し得る。止めた事実は即時に見えなければ意味がない。
      isSpendingHalted(),
      // 失敗しても投げない（status: "unavailable" で返る）ので、他の数を道連れにしない。
      getErc8004MatchCached(),
      // Use by others, each figure with its period, read time and source. A figure that cannot be
      // read or published is left out, so a failure here never fails the aggregate read.
      // Capped at 1.5 s: an npm outage is not cached, and must not hold a CDN miss for 5 s.
      Promise.race([
        readAdoption(),
        new Promise<Adoption>((resolve) => setTimeout(() => resolve({}), ADOPTION_BUDGET_MS)),
      ]).catch((): Adoption => ({})),
      readPublicClientUsage(),
      Promise.race([
        getSettlementIndexCached(),
        new Promise<{ status: "unavailable"; reason: "timeout"; readAt: string }>((resolve) =>
          setTimeout(() => resolve({ status: "unavailable", reason: "timeout", readAt: new Date().toISOString() }), SETTLEMENT_INDEX_BUDGET_MS),
        ),
      ]).catch((): { status: "unavailable"; reason: "timeout"; readAt: string } => ({
        status: "unavailable",
        reason: "timeout",
        readAt: new Date().toISOString(),
      })),
      // 払われたのに有料の L1 を買えずに閉じた優先測り直しの件数と最古の申し込み時刻（2026-12-09）。id・払い手・tx は出さない。
      // 公開頁のキャッシュには載せず毎回読む（spendingHalted と同じ）。読めなければ unavailable で、他の数を道連れにしない。
      Promise.race([
        readPriorityRetestClosedUnmet(getDb()),
        new Promise<PriorityRetestClosedUnmet>((resolve) =>
          setTimeout(() => resolve({ status: "unavailable", readAt: new Date().toISOString() }), PRIORITY_RETEST_READ_BUDGET_MS),
        ),
      ]).catch((): PriorityRetestClosedUnmet => ({ status: "unavailable", readAt: new Date().toISOString() })),
    ]);
    const tierInvariant = validateL1SettledTwoTier(stats.l1);
    if (!tierInvariant.ok) {
      logServerErrorSafe("observatory_state_tier_invariant", new Error(tierInvariant.reason));
      return signedJson(request, { error: "observatory_unavailable" }, { status: 503, headers: perCaller });
    }
    return signedJson(
      request,
      {
        ...stats,
        catalogSnapshots: publicCatalogSnapshots(stats.catalogSnapshots),
        catalogSourcesNotRead: CATALOG_SOURCES_NOT_READ,
        byChain,
        publicApiUsage,
        sellerEdgeOverhead: sellerEdgePublicOverhead(),
        /**
         * vet402 自身が L1 の支出を止めているか。true の間は l1 の件数が動かないので、
         * 静かな日と止めている日を取り違えないための鮮度情報（l1.lastAttemptAt と併読する）。
         * **測られる側の状態ではない。** 何を読んでそう決めたか（source）は出さない——
         * 運用の内部事情であって、引用される事実ではない。
         */
        spendingHalted: halt.halted,
        /**
         * 有料の優先測り直し（2026-12-09）: 払われたのに有料の L1 を買えずに閉じた申し込み（expired・refused）の件数と、
         * その中で最も古い申し込みの時刻。外の見張りが本番 DB を読まずに気づくための運用の数で、測られる側の事実ではない。
         * 申し込みの id・払い手・tx・URL・ホストは出さない。払いが確かめられた行と不明な行（unknown:・reserved:）を分けて出す（2026-12-09 監査 SRE#2）。件数は閉じた累計（返金を済ませた印の列はまだ無い）。
         */
        priorityRetestClosedUnmet,
        /** Share of active catalog endpoints with an L0 measurement in the last 7 days. */
        coverage7d: coverage,
        coverage7dDefinition: COVERAGE7D_DEFINITION,
        measurementAge,
        measurementAgeDefinition: MEASUREMENT_AGE_DEFINITION,
        // The top-level totals count every listing including testnets (Base
        // Sepolia); `byChain` is mainnet-only, matching the HTML page's
        // "Mainnets only" table. State this so a consumer summing byChain and
        // finding it below `totalEndpoints` sees why, rather than a silent gap.
        byChainScope: "mainnet_only",
        // 2026-09-29 監査 5 周目: byChain は「mainnet と分かっている」network だけ。外に出た分を数で出す
        // （sum(byChain) + byChainTestnetEndpoints + sum(byChainUnclassified) = totalEndpoints）。
        byChainTestnetEndpoints: chainScope.testnetEndpoints,
        byChainUnclassified: chainScope.unclassified,
        // 2026-09-29 監査 5 周目: delivered の率を 2 つの分母で並べる（保留を分母に入れた率だけだと誤解を招く）。
        l1Rates: deliveredRates(stats.l1),
        adoption,
        disclaimer:
          "Aggregate L0/L1 measurements over the public x402 discovery catalog. Catalog source: the CDP x402 Bazaar, the Circle x402 discovery, and the MPP directory (and equivalent public discovery surfaces). Discovery surfaces vet402 does not read are outside the measured population. A chain can also appear here with a small count because only part of its listings reach this catalog. Absence or a small count is a coverage limit, not a finding. Facts with denominators, not an assessment of any operator. 'unverified' means vet402 has no grounds to publish pass or fail yet, most often because the endpoint has not been probed. It does not mean dead. publishedPass counts endpoints on record whose latest L0 probe passed, including delisted endpoints, so it can exceed activeEndpoints. publishedPassActive is the part on active records, and publishedPassActiveProbeOlderThan7d is the part of that whose latest probe is more than 7 days old (a pass stands until the next probe). l1.endpointsSettled counts endpoints (active or not) with at least one settled row and is the sum of l1.endpointsSettledSellerReceipt (at least one settled row whose transaction the seller named in its settlement receipt, settlement_source=seller_claim) and l1.endpointsSettledIndexOnly (the seller returned no receipt, and every settled row's transaction was found by vet402's own settlements index, settlement_source=vet402_index, or named in a Circle Gateway batch, settlement_source=circle_gateway). l1.endpointsDelivered counts endpoints (active or not) with at least one delivered row. l1.endpointsSettled minus l1.endpointsDelivered counts endpoints where at least one payment settled and no paid request has come back delivered so far, including endpoints whose settled rows are all held as inconclusive. l1.settled is the transfer vet402 re-read on-chain. l1.settledCircleGateway counts settled rows in a Circle Gateway batch, with no separate transfer to the payee. l1.delivered is a settled attempt whose paid request also answered HTTP 2xx other than 202 Accepted, with a non-empty body, or answered 202 Accepted and vet402 later fetched the result URL in its body and found the job complete with a result beyond status words (since rules 2026-12-08.2, the result part since 2026-12-09.1). l1.inconclusive counts paid attempts held rather than counted against the seller, split in l1.inconclusiveByReason: settled4xx (the payment settled and the paid request answered 4xx), unsettled4xx (the paid request answered a 4xx other than 402 and no settlement receipt came back, including sellers that validate a request before settling it, since 2026-09-17) and payerUnfunded (a 402 or 5xx during 2026-09-13T00:00Z to 2026-09-15T23:49Z, when vet402's own Base payer wallet had run out of USDC, since 2026-09-17). vet402 cannot always form the request a seller expects (no API key of the seller's, and a POST body only when the seller declares one), so a 4xx cannot be separated from a request vet402 itself formed wrongly, the same principle the methodology already applied to path_template URLs, extended to the body and the authentication header. l1.inconclusiveSettled is the settled part of l1.inconclusive and is out of the denominator for delivered. l1.settledResultUnseen counts settled rows where vet402 did not see the result (a 202 Accepted not yet fetched and found complete with a result beyond status words, or no HTTP answer before vet402 stopped waiting). They do not count against the seller (except a 202 whose result URL vet402 found finally failed, which stays in this count and counts against the seller since rules 2026-12-09.1), and a held row is not in it. l1.settledResultUnseenByAnswer splits it: accepted202 plus noAnswer equals l1.settledResultUnseen. l1.asyncResultFollow covers every settled 202 Accepted (settledAccepted202) by what vet402 found when it fetched the result URL in the 202 body later, with no payment (since rules 2026-12-08.2): delivered (complete, counted in l1.delivered), pending (still processing), unknown (a 2xx that reads as neither complete nor processing, says complete with nothing but status words, or says failed only inside a result object or next to a result), failed (the seller said failed or cancelled), gone (404 or 410, or an answer saying expired, error, timeout or not found), error (another 4xx or 5xx), refused (the URL broke vet402's fetch rules, so it was not fetched), unreachable (timed out or no connection) and not_followed (not fetched yet, including a 202 with no result URL in its body). The buckets sum to settledAccepted202, and settledAccepted202 minus delivered equals settledResultUnseenByAnswer.accepted202. A row with no HTTP answer has no result URL and is not fetched. The ledger export carries the same per row with ?include=async_result (result_unseen, async_result). Settled minus delivered minus inconclusiveSettled minus settledResultUnseen counts settled rows that are not delivered, not inconclusive and whose answer vet402 saw (a 3xx, a 5xx or an empty 2xx body), not a 4xx vet402 could have malformed. l1.settledNotDelivered publishes that count directly (before rules 2026-12-08.1 it also held 202 Accepted and rows with no HTTP status). All three l1Rates denominators below (attempts, notHeld, finalOutcome) leave out settledResultUnseen since rate_formula ratio-pct1-v2 (rules 2026-12-08.1), and l1Rates.denominators.resultUnseen carries that count. l1.settled is published at two evidence strengths whose counts sum to it. The settlement asset is " +
          PINNED_ASSETS_WITH_ISSUER_TEXT +
          ". l1.settledNonceBound re-read the one-time value stored for that purchase (the EIP-3009 authorization nonce on " +
          EIP3009_CHAINS_TEXT +
          ", a memo vet402 wrote on Solana, the indexed memo of a TIP-20 TransferWithMemo on Tempo, the hash of the signed blob on XRPL), so that transaction is the one for that purchase. Stellar is not in this count. The Stellar re-read checks payer, payee, amount and asset. l1.settledAmountPayeeOnly matched payer, payee, amount and asset and did not bind a one-time value. That tier holds rows that settled before the nonce binding shipped at 2026-09-04T12:00:00Z, and it holds Stellar rows. Rows in that tier are not demoted. vet402 does not refute a seller on evidence it does not hold. Read the weaker tier as a weaker claim, not as a finding about the seller. l1.settledTimeWindowOk counts settled rows whose settlement block time falls within -5/+15 minutes of the attempt. l1.settledTimeWindowUnknown counts settled rows with no block time on record. l1.settledLateLinked counts settled rows whose transaction the seller did not name: the paid response carried no settlement receipt, and vet402's own settlements index found the transfer afterwards (payer, payee, exact amount, time window) before the same on-chain re-read. It is a different axis from the two evidence strengths and is not part of their sum. The ledger export marks those rows settlement_source=vet402_index (Keeta lane copies use vet402_lane_record and are not in this count). l1.byChain covers every chain an L1 attempt ran on and sums to the l1 totals. Top-level totals include testnets. The top-level byChain is L0 and mainnet-only (byChainScope): it counts only network ids vet402 knows to be mainnets, byChainTestnetEndpoints counts the known testnets left out, and byChainUnclassified lists, verbatim with their counts, the network ids vet402 cannot name as either (left out of byChain rather than assumed to be mainnets), so sum(byChain) + byChainTestnetEndpoints + sum(byChainUnclassified) = totalEndpoints. l1Rates puts delivered over three denominators side by side: deliveredOfAttemptsPct is l1.delivered / l1.attempts, whose denominator includes the held attempts (l1.inconclusive) and the attempts still awaiting on-chain re-read (l1.awaitingReread). deliveredOfNotHeldPct is l1.delivered / (l1.attempts - l1.inconclusive), whose denominator still includes the awaiting rows. deliveredOfFinalOutcomePct is l1.delivered / (l1.attempts - l1.inconclusive - l1.awaitingReread), the share of attempts with a counted, final outcome that delivered. Percentages have one decimal and are null when the denominator is 0. l1.awaitingReread counts rows at settle_claimed (the seller asserted a settlement and vet402 has not yet re-read it on-chain, and the daily re-read runs at 14:00 UTC). l1.awaitingRereadOlderThan1d and l1.awaitingRereadOlderThan7d count those whose attempt is more than 1 and 7 days old, and l1.awaitingRereadOldestAttemptAt is the oldest one. A row stays there while the chain read cannot settle it either way (for example a transaction the RPC does not return yet), so a few rows wait far longer than a day. withdrawnFail counts endpoints with catalog status delisted whose newest probes would publish as fail. Those endpoints are left out of publishedFail. A pass on a delisted endpoint stays in publishedPass." +
          " l1.byFacilitator groups L1 purchase rows by facilitator id derived from row evidence (circle_gateway from raw_response_meta.circleGateway batchTx, xrpl:0 as xrpl_t54, eip155:4217 as tempo_mpp, stellar:pubnet as stellar_facilitator). Rows where the seller-side facilitator cannot be read from the row are unknown (for example Solana exact and Base EVM EIP-3009 where the seller-side facilitator is not stored on the ledger columns vet402 publishes). The unknown bucket is always present, including when its count is zero. Sums of attempts, settled, delivered and inconclusiveSettled across buckets equal the matching l1 totals." +
          " catalogUsability repeats totalEndpoints, publishedPassActive, and l1.endpointsDelivered under clearer names and adds onTemporaryHost (hosts on pooled tunnel suffixes in registered-domain.ts POOLED_SUFFIXES). catalogUsability.figures carries count, asOf, glossaryId, and definitionUrl for each of those four counts. catalogUsability.temporaryHostSuffixes lists the suffixes used for onTemporaryHost." +
          CATALOG_SNAPSHOTS_DISCLAIMER_SUFFIX,
        /**
         * ERC-8004 段階 A（2026-11-08）: 購入の payTo と Base の ERC-8004 agent の持ち主の完全一致。
         * 自分の readAt を持つ（公開の集計と同じ 300 秒の窓で載せる）。読めなければ unavailable で、0 は出さない。
         */
        erc8004: { ...erc8004, about: ERC8004_ABOUT },
        settlementIndex,
        humanReadable: "https://vet402.com/observatory/state",
        methodology: "https://vet402.com/observatory/methodology",
        // 引用されて初めて配布になる。ライセンスと取得日を本文に入れておかないと、
        // 機械が引いた数字は出所を失う（2026-08-25）。
        license: "CC-BY-4.0",
        licenseUrl: "https://creativecommons.org/licenses/by/4.0/",
        retrievedAt,
        cite: citeAs("observatory", `${SITE_URL}/api/v1/observatory/state`, retrievedAt),
      },
      {
        headers: {
          ...shared,
          ...mergePublicReadCorsHeaders({}),
          // Counts move as probes finish, including within minutes (coverage moved
          // inside six minutes on 2026-10-20). This 15 min shared cache sits in
          // front of scans. It is not a claim that the body stays frozen until
          // the next cron. Quote retrievedAt from this body.
          "Cache-Control": "public, s-maxage=900, stale-while-revalidate=1800",
        },
      },
    );
  } catch (error) {
    logServerErrorSafe("observatory_state", error);
    return signedJson(request, { error: "observatory_unavailable" }, { status: 503, headers: perCaller });
  }
}
export async function OPTIONS() {
  return publicReadOptionsResponse();
}
const __disallowed = exportDisallowedMethodHandlers(["GET", "OPTIONS"]);
export const { POST, PUT, PATCH, DELETE } = __disallowed;
export const HEAD = headFromGet(GET);
