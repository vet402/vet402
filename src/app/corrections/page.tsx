import type { Metadata } from "next";
import Link from "next/link";
import { headers } from "next/headers";
import { SUPPORT_EMAIL, SUPPORT_MAILTO } from "@/lib/support";
import { pageMetadata, breadcrumbJsonLd } from "@/lib/seo";
import { safeJsonLd } from "@/lib/util/json-ld";
import { WideColumn } from "@/components/site/WideColumn";
import { isRecordsUnread, readDecoration, readRecord } from "@/lib/public/records-read";
import { PublicRecordsFailedPage } from "@/components/site/PublicRecordsFailedPage";
import {
  CORRECTIONS_PAGE_MAX,
  countCorrectionsByReason,
  listCorrections,
  type CorrectionRow,
} from "@/lib/observatory/corrections";
import { getEndpointNames } from "@/lib/observatory/reader";
import { catalogWithdrawalCorrectionAction } from "@/lib/observatory/l0-verdict";

/**
 * /corrections — the log the site has been promising.
 *
 * 2026-08-13 UX監査R1 [C8]。「Corrections are logged publicly」は LP §3.3 と
 * llms.txt の2箇所で約束していたのに、その置き場は 404 だった。約束した
 * 帳簿が存在しないのは、accuracy 頁が存在しないのと同じ性質の欠陥になる
 * ——「実測を公開する」と言っている製品が、自分の誤りの記録だけ持っていない
 * ことになる。
 *
 * 今日の件数は0件。/accuracy が既に採っている作法（数字が無いうちは方法を
 * 先に出し、空であることを正直に書く）をそのまま踏襲する。件数が増えたら
 * ここが表になる ―― その時に初めて表を作るのでは、また同じ空白期間が出る。
 *
 * 記録はまだ手で足す。訂正が発生してから自動化を作るのが順序で、0件のうちに
 * DB テーブルを掘るのは、動いていることの証明にならない配管を1本増やすだけ。
 */

export const metadata: Metadata = pageMetadata({
  title: "Public corrections to vet402 scores and results",
  description:
    "Every correction vet402 has issued to a published score or verification result, with what was wrong and what changed.",
  path: "/corrections",
});

type Correction = {
  /** 訂正を公開した日 (UTC, YYYY-MM-DD) */
  date: string;
  /** 何についての訂正か。アドレスや agent id を書く場合は当人の申立てが前提。 */
  subject: string;
  /** 何が間違っていたか */
  wrong: string;
  /** 何をしたか */
  action: string;
};

/**
 * 発行済みの訂正（新しい順）。
 *
 * 公開した判定・数字・説明の誤りを直したら足す。申立て（ToS §8）を受けた時に限らず、
 * 自分で見つけた誤りも足す（2026-11-02 の /decision の件など）。「見解の相違で変えなかった」
 * ものはここには載らない（訂正ではないため）が、それは §2 に書いてある。
 */
const CORRECTIONS: Correction[] = [
  {
    date: "2026-12-28",
    subject: "GET /api/v1/delivery/sellers.json row split by paid chain",
    wrong:
      "Before this date the delivery feed listed one row per active listing in the 30-day window. Counts on that row mixed signed purchases on every chain vet402 paid on for the URL and method, and price_usd always showed the catalog price even when the row was read for another chain.",
    action:
      "Since 2026-12-28 the feed lists one row per URL, method and chain vet402 paid on in the window. Counts, delivery rates, last_delivered_* and pay-policy hints on a row use only purchases on that chain. price_usd is the catalog listed price on the listing chain row and null on other paid-chain rows. Bazaar annotate, by-resource and after-pay read the same rows.",
  },
  {
    date: "2026-12-08",
    subject: "The same 202 Accepted and no-answer payments still counted as not delivered in other published numbers",
    wrong:
      "The change in decision rules 2026-12-08.1 below left other published numbers as they were. They still counted a 202 Accepted and a paid request with no HTTP answer as not delivered, or kept them in the denominator of a delivered rate, although vet402 did not see the result. " +
      "Read on 2026-12-08 before 12:00 UTC, with no attempt awaiting re-read: the l1Rates shares on /api/v1/observatory/state were 63.7% of paid attempts and 86.4% both excluding held attempts and of attempts with a final outcome, with 419 such rows in their denominators. " +
      "The home page showed 550 settled and not delivered where l1.settledNotDelivered was 131. " +
      "The accuracy ledger replay counted them as paid and undelivered: 101 BLOCK points in October 2026 and 0 rows of unknown delivery. " +
      "The same shape reached the purchases API and the delivery rate on the record page of 301 listings, the noindex rule of record pages (on the 12:05 UTC read, 7,011 listings counted as not delivered, 196 of them because of these rows and no other undelivered row), the fix-first board on /sellers (156 listings whose latest attempt is one of these, on the 12:04 UTC read), the seller and buyer dashboards, safePay buyer reports, the delivered rate on the home paste check, the rate per payment protocol, the not delivered sentence on each /x402/chains page and the settled without delivery column of the per-chain table on /memo.",
    action:
      "Changed on 2026-12-08 in rate_formula ratio-pct1-v2 of l1Rates. The three denominators now leave out l1.settledResultUnseen, which l1Rates.denominators.resultUnseen carries, so the shares read 64.8%, 88.5% and 88.5% on the same read. The dashboards use the same three denominators. " +
      "The home page shows l1.settledNotDelivered (131) and a separate line for results vet402 did not see. The accuracy ledger counts these rows as unknown delivery and does not rewrite the frozen months: 67 BLOCK points in October 2026 and 247 rows of unknown delivery over October and November. " +
      "The purchases API, the record pages (6,815 listings counted as not delivered on the same read, 196 fewer), the fix-first board, safePay buyer reports and the per-protocol rates leave them out of not delivered and count them on their own line. Each /x402/chains page leaves them out of the other settled purchases that are not delivered and counts them in a separate result not seen sentence, and the per-chain table on /memo shows them in a Settled, result not seen column next to Settled, not delivered (incl. 4xx held). /api/v1/check adds delivery.result_unseen, and the home paste check leaves it out of the rate it compares. " +
      "The entry below says that vet402 does not fetch a queued result later. Since decision rules 2026-12-08.2 (06:00 UTC the same day) vet402 fetches the result URL named in a 202 Accepted body with no payment, and a result that says the job is complete counts as delivered on the surfaces above, including the delivery values in delivery.csv and export.csv.",
  },
  {
    date: "2026-12-08",
    subject: "A 202 Accepted or a paid request with no HTTP answer counted as paid and not delivered",
    wrong:
      "After a payment moved money, a 202 Accepted (the seller queued the work) and a paid request that gave no HTTP answer before vet402 stopped waiting were counted in l1_paid_not_delivered, in settled_not_delivered_30d and in the delivery rate of /api/v1/delivery/sellers.json, and in l1.settledNotDelivered on /api/v1/observatory/state. " +
      "vet402 does not fetch a queued result later, and it waits 20 seconds on most chains, so in both cases vet402 did not see whether the seller delivered. " +
      "Read on 2026-12-08 over the 30-day window: 37 listings carried l1_paid_not_delivered, and for 32 of them every such attempt after their last delivery was one of these two shapes (4 answered 202, 32 gave no answer). None of these attempts was on the seller's side on /sellers, and none of them made a BLOCK.",
    action:
      "Changed in decision rules 2026-12-08.1. Unless /sellers puts the attempt on the seller's side, these attempts are left out of l1_paid_not_delivered, settled_not_delivered_30d and the delivery rate (rate_formula v1.1-wilson95), and l1.settledNotDelivered leaves them out too and l1.settledResultUnseen counts them. " +
      "For the payer they add l1_paid_result_unseen, a WARN that allow_without_l1 does not waive, so none of the 32 listings moves from WARN to ALLOW. The rows stay in the ledger and on /sellers as not sorted. " +
      "In a follow-up change they also left the delivered rate under Called and delivered on /sellers/{host}, which now counts them on a separate result-not-seen line, and the 80% delivered-rate floor of /api/v1/find and find_x402_sellers. " +
      "In the ERC-8004 weekly JSON and the weekly successRate they are outcome result_unseen and out of the rate from ISO week 2026-W50 (from 2026-12-07T00:00Z), a week vet402 has not sent on-chain. Earlier weeks keep their published bytes, because the feedbackHash of a sent week is on-chain.",
  },
  {
    date: "2026-11-02",
    subject: "role=payee answering BLOCK with retry_burst for payers who buy from one resource often",
    wrong:
      "role=payee answered BLOCK with retry_burst when more than 30% of the gaps between a payer's payments to one resource were 60 seconds or shorter, and the text called those payments retry bursts. " +
      "A settled row is a payment that moved money. It does not show whether an earlier try was refused, so an agent calling the same API once a minute read as a retry pattern. " +
      "Read on 2026-11-02T09:01Z over the 30-day window: 9,455 of the 11,819 payers with a measured gap were over the line, 9,304 of the 11,086 on Base.",
    action:
      "Changed on 2026-11-02 in decision rules 2026-11-02.3. Short gaps do not affect role=payee now, and the code retry_burst is retired. " +
      "The share stays in facts as short_interval_payment_rate, and retry_burst_rate stays beside it with the same value, marked deprecated. " +
      "The BLOCK for a block list, a sybil signal and an input that could not be read did not change. The sybil signal needs a shared funder. Read on 2026-11-02T09:16Z, the funder index held 39 wallets and no payer in the window shared a funder in it, so an ALLOW here does not show that a payer is independent. " +
      "Run over the same read, before any caller's own block list, 9,455 answers move off BLOCK: 5,361 to WARN, most of them payers first seen less than 7 days ago, and 4,094 to ALLOW.",
  },
  {
    date: "2026-11-02",
    subject: "/decision reading L2 from the last 30 days of deliveries",
    wrong:
      "The published rule reads L2 from the latest delivery. /decision and the facts API looked at deliveries from the last 30 days and no further, so a checked mismatch read not_checked once its delivery left the window, and its BLOCK became a WARN with no new purchase. " +
      "Read on 2026-11-02T02:14Z, 2,358 listings had their last delivery outside the window. In 7 of them it named missing keys (5 listed, 2 delisted), and in 578 it conformed. " +
      "57 of the 2,358 had a signed attempt in the window and did not read l1_stale, and 2 of those read l1_never_delivered next to a last_delivered_at.",
    action:
      "Changed on 2026-11-02. L2 now reads the latest delivery at any age. Those 7 listings moved from WARN to BLOCK (l2_mismatch). For a caller who does not set allow_without_l1, the other listings keep their recommendation. A caller who sets it can now get an ALLOW on 441 listings whose latest delivery conformed. An older row with no recorded reason and no named key is not read as a mismatch, because it cannot show whether the body was cut or broken: it reads undeclared when the listing declares no output schema, and not_checked when it does. " +
      "The same reading applies to the record pages and to l2_reading in export.csv: read on 2026-11-02T03:38Z, 592 rows in the 90-day export moved off mismatch, 432 to no_declaration and 160 to not_checked. l2_schema keeps the value recorded at the time. " +
      "A listing with an older delivery now reads l1_stale, not l1_never_delivered. The decision rules version is now 2026-11-02.2.",
  },
  {
    date: "2026-11-02",
    subject: "role=payee answering BLOCK for Base payers because a wallet lookup ran out of time",
    wrong:
      "role=payee answered BLOCK with erc8004_unavailable to each of nine Base payers called on 2026-11-01, and the text called it an input that could not be read, to retry later. Retrying would not have helped for hours. " +
      "The agent index ran once a day and the live read of the blocks since then has 3 seconds: run locally on 2026-11-02 against public RPC, 34,000 blocks ran out of time and 5,400 blocks took 1.1 seconds. " +
      "retry_burst_rate also stopped at the oldest 2,000 rows of a payer's window: read on 2026-11-02T01:28Z, 116 payers had more rows than that, and retry_burst came out the wrong way round for 3 of them: 2 gain it and 1 loses it.",
    action:
      "Changed on 2026-11-02. The agent index now runs at 3-hour intervals, and the reason for a failed read goes to the server log. A failed read still answers BLOCK: fail-closed is the published rule. retry_burst_rate now counts the whole window.",
  },
  {
    date: "2026-11-02",
    subject: "verified_terms.amount described as the asset's base units",
    wrong:
      "The API docs and the MCP text said verified_terms.amount was in base units with 6 decimals. It is in vet402's 6-decimal ledger units. USD1 on BNB Chain has 18 decimals and USDC on Stellar has 7, so a 402 on those chains, compared as written, read far higher than the record.",
    action:
      "Text changed on 2026-11-02. The value did not change. Multiply it by 10^12 on BNB Chain and by 10 on Stellar before comparing it with a 402.",
  },
  {
    date: "2026-11-02",
    subject: "/decision answering WARN on a second L0 fail older than 30 days",
    wrong:
      "/decision and the facts API read L0 probes from a 30-day window. A failing listing is probed less often, so the second of two failures in a row could leave that window. " +
      "The answer was then l0_unverified_single_fail, a WARN, while the L0 CSV and the record page read the same probes and showed fail or withdrawn. " +
      "Read on 2026-11-01T22:42Z, this applied to 1,203 listings: 118 listed and 1,085 delisted.",
    action:
      "Changed on 2026-11-02. When the window holds fewer than two probes and they failed, the streak now counts the newest older probes. " +
      "Those listings moved from WARN to BLOCK (l0_fail) unless another reason already blocked them. " +
      "The published rule did not change: two measured failures in a row. The decision rules version is now 2026-11-02.1. " +
      "A listing with no probe in the window keeps its recommendation, and its cause now reads l0_unverified_no_recent_probe instead of l0_unverified_not_probed: " +
      "12,697 listings read on 2026-11-01T23:12Z, 2,633 of them with the newest two probes failed, which the L0 CSV shows as fail or withdrawn.",
  },
  {
    date: "2026-10-24",
    subject: "Counting other measurement services as real buyers",
    wrong:
      "settlement_30d_real counted a payment as a real buyer when the row was not self_deal, not circular, and not a wallet vet402 pays from. " +
      "The seller of api.ozdreamtools.de reported in public that two payers on that route describe themselves as measurement or inspection services " +
      "(github.com/vet402/vet402/issues/43). Those payments sat in settlement_30d_real. " +
      "Two further payers on the same route sent a generic node User-Agent. Nothing public names what those two are, so they stay in the real count.",
    action:
      "Changed on 2026-10-24. A payer on the published measurement list is stored as wash_flag measurement and leaves settlement_30d_real. " +
      "The count is published as settlement_30d_measurement, separate from settlement_30d_test. " +
      "The list, with the public page each row came from, is on the methodology page. " +
      "The two listed addresses on Base are Crosspeel 0x8d2a47cbd262e1bc5ee0645c81899f9896957d37 and Mizan 0xe3badbd4f38214b9eae528a1a5398f6678f63fb3. " +
      "Rows already in the index were moved on 2026-10-24: 1,632 payments in 840 rows of the per-day rollup. " +
      "A short run of payments from one payer on one route was checked as a second signal. " +
      "It was not used to mark rows, and it was not used to move rows out of the real count, because that shape also fits payers with no public measurement page.",
  },
  {
    date: "2026-10-24",
    subject: "Counting a route the catalog no longer lists as a published fail",
    wrong:
      "A route absent from a complete fetch of the public discovery catalog stayed in the published fail count when its newest probes failed. Catalog status delisted is that absence. It is written when a complete fetch no longer lists a route that the previous snapshot listed. The seller's own discovery document is not what this count reads.",
    action:
      catalogWithdrawalCorrectionAction(),
  },
  // 2026-10-21: 2026-09-05 の action に残した "harder test" を撤回する。履歴の文は消さない。
  {
    date: "2026-10-21",
    subject: "Withdrawing the sentence that called a named purchase the harder test",
    wrong:
      "The correction dated 2026-09-05 about purchases described as covert left this claim in its account of the fix: " +
      "naming vet402 is the harder test, and a seller that knows who is watching and still takes the payment without " +
      "delivering has been measured under the best conditions it will get. That claim does not follow from the measurement. " +
      "A purchase that succeeds for vet402 does not stand in for another buyer.",
    action:
      "The 2026-09-05 entry stays in this log unchanged, including the sentence this entry withdraws. The methodology " +
      "page states the limit in its place: a purchase that succeeds for vet402 does not stand in for another buyer, and " +
      "the same seller can return a different answer to a request that does not carry the vet402 User-Agent.",
  },
  {
    date: "2026-10-21",
    subject:
      "Publishing Stellar pubnet settlements in the nonce-bound count, and describing settled with a shorter asset list than the chains vet402 pays",
    wrong:
      "Stellar pubnet settled rows were published as nonce-bound. The re-read checks payer, payee, amount and asset. " +
      "It does not compare the one-time value stored for that purchase. A fee sponsor changes the transaction hash, " +
      "so a transfer of the same amount to the same payee can match. The state reading at 2026-10-20T22:55:08Z " +
      "is not stored elsewhere in the repository. This correction is the remaining source for that reading: " +
      "stellar:pubnet.settled was 30, with 30 in the nonce-bound count and 0 in the amount and payee count. " +
      "The public asset sentence stopped at USDC on Base, Arc, Celo and Solana, USDC.e on Tempo, and RLUSD from its " +
      "fixed issuer on XRPL. It left out USDC on Stellar and USD1 on BNB Chain. BNB Chain does bind the EIP-3009 authorization nonce.",
    action:
      "Reclassification. The settled count was not moved. A stellar:pubnet row that is settled is published as amount and payee. " +
      "It stays settled. l1.settledNonceBound plus l1.settledAmountPayeeOnly still equals l1.settled. No purchase status changed. " +
      "The asset list on the state page, the state API disclaimer, the FAQ, the methodology and the vocabulary now name " +
      "USDC on Stellar and USD1 on BNB Chain. BNB Chain stays in the nonce-bound count. The chain key in l1.byChain stays stellar:pubnet. " +
      "Live counts are on /observatory/state.",
  },
  {
    date: "2026-09-17",
    subject:
      "Counting a seller's refusal of a request we formed wrongly against the seller, because the seller refused before settling",
    wrong:
      "Since 2026-09-05 we held a 4xx as inconclusive, but we applied that to settled payments alone. A seller that " +
      "checks the request before it settles the payment answers a malformed request with a 4xx and takes nothing; " +
      "that row was written as settle_failed with no transaction and published in the harsher bucket, next to sellers " +
      "that charged for the same kind of request and were labelled inconclusive. The sellers who declined to charge " +
      "us for our own mistake read worse than the ones who charged. Reading the public export (retrieved " +
      "2026-09-16T22:27Z, last 30 days): 2,487 paid attempts ended settle_failed, with no transaction and a 4xx other " +
      "than 402 (400 x2,157, 422 x294, 404 x15, 401 x12, 403 x4, 405 x4, 415 x1), across 1,975 endpoints, against " +
      "266 settled attempts answered with a 4xx. Part of the cause was ours in a second way: we sent {} on a POST " +
      "even when the seller's 402 declared the body it expects in extensions.bazaar.info.input.body, and our " +
      "methodology said a listing does not tell us the body. A seller, api.insumermodel.com, reported both in " +
      "public, with its own 2026-09-12 row as the example (github.com/vet402/vet402/issues/29).",
    action:
      "Changed on 2026-09-17. A paid attempt answered with a 4xx other than 402 and no settlement receipt is now held " +
      "as inconclusive (reason unsettled_4xx), beside the settled case (settled_4xx): it does not count toward a " +
      "BLOCK or against delivered, and it keeps its status and HTTP code on the endpoint's page. The label follows " +
      "the reason, not whether money moved. Some of these rows do settle later, when a seller settles and still " +
      "answers 4xx; the late-settlement recovery then moves them to settled, where they stay held. A POST now sends " +
      "the body the seller's 402 declares, as declared, when it is a JSON object or array of at most 16 KB, and " +
      "records which body it sent. The counts ship as l1.inconclusiveByReason on /api/v1/observatory/state, as " +
      "inconclusiveByReason on the per-endpoint purchases API, and as the held_reason column of " +
      "export.csv. The decision rules version is now 2026-09-17.1.",
  },
  {
    date: "2026-09-17",
    subject: "Refuting two real Tempo settlements because our verifier read the memo from the wrong place",
    wrong:
      "vet402 began buying on Tempo through MPP on 2026-09-17. The first two purchases settled on-chain: " +
      "0x0883890465be42c6309786c62defb67917e521c6a70252bc6bbeaede264112f5 (aviationstack.mpp.tempo.xyz, 0.005 USDC.e) " +
      "and 0xbd1049edadb1b676fe51f65246b2b919ffb677ebff10a3d8a3ea6241aede95e8 (fal.mpp.tempo.xyz, 0.04 USDC.e). " +
      "Each carries a TransferWithMemo from our payer to the recipient the seller's MPP challenge declared, for " +
      "the exact amount, with the memo we signed. Our settlement verifier marked both settle_claim_refuted " +
      "(our ledger records the check at 2026-09-17T18:45Z) with the reason nonce_not_used, " +
      "which reads as the seller claiming a settlement that did not happen. The sellers were right and we were " +
      "wrong: the TIP-20 event indexes the memo, so it arrives as the fourth topic of the log, and our verifier " +
      "looked for it in the log data. The tests used a log shape we had assumed, not one read from the chain.",
    action:
      "Changed on 2026-09-17 (UTC). The verifier reads the memo from the indexed topic, with the production receipt " +
      "of the second purchase as a test fixture, and the settlement indexer declares the event the same way and no " +
      "longer writes a row when a log decodes without an amount. When we read our ledger at 2026-09-17T21:30Z it " +
      "held two Tempo purchase rows, these two. Once this change is live we put both rows back to settle_claimed so " +
      "the corrected verifier checks them again, and we record the result in the public handoff log " +
      "(docs/handoffs/CHANGELOG.md in the repository). The rows stay published with their transaction hashes, so " +
      "the receipts can be read from any Tempo RPC with eth_getTransactionReceipt.",
  },
  {
    date: "2026-09-17",
    subject: "Recording our own empty wallet as sellers refusing payment, 2026-09-13 to 2026-09-15",
    wrong:
      "From the first batch of 2026-09-13 until a manual run at 2026-09-15T23:49Z, the Base wallet vet402 buys from " +
      "had run out of USDC, and the runner kept signing. Sellers answered those payments with 402, as they should, " +
      "and we recorded each one as settle_failed against the seller: 972 rows across 965 endpoints in the public " +
      "export. 402 counts were 0 on 2026-09-12 and 314, 313 and 352 on the three days that followed. Some sellers " +
      "answered the same unfunded payments with a 5xx instead, and those were recorded the same way: 60 rows across " +
      "60 endpoints (500 x50, 503 x8, 502 x2), 17, 27 and 17 on those three days against 0 to 11 on the days " +
      "around them. 57 endpoints " +
      "reached zero deliveries on three or more signed attempts in that state, which was then the condition for a BLOCK (since rules 2026-09-29.3 an L1 BLOCK needs a payment that settled without delivery, twice). " +
      "Nothing checked the balance before signing, and nothing alerted on the change.",
    action:
      "Changed on 2026-09-17. A 402 or 5xx with no transaction on Base from 2026-09-13T00:00Z to 2026-09-15T23:49Z " +
      "is held as inconclusive with the reason payer_unfunded: it does not count toward a BLOCK or against " +
      "delivered, it is no longer listed as a loss on /decisions, and the rows stay published. A 402 or 5xx outside " +
      "that window still counts, because it says the seller did not accept our payment or failed to serve it. The runner now reads the payer's USDC balance on each chain before it signs, once per batch; " +
      "when the balance is short or cannot be read it does not sign and writes no row, so the seller is picked " +
      "again in the next batch, and the shortfall is logged. The counts ship as payerUnfunded in " +
      "l1.inconclusiveByReason and as held_reason in export.csv.",
  },
  {
    date: "2026-09-05",
    subject:
      "Naming named companies as having taken payment without delivering, when the failing request may have been ours",
    wrong:
      "Every settled purchase whose paid response was not 2xx was published as settled-and-not-delivered, and the " +
      "endpoint badge distributed that as a sentence a reader takes as a verdict on the seller. Reading the public " +
      "export on 2026-09-05: of 1,669 settled rows, 180 answered 4xx or 5xx, and 157 of those 180 (87%) were 4xx " +
      "— 400 x109, 422 x33, 401 x11, 404 x8, 403 x4. A 4xx means the request that arrived was not one the server " +
      "would accept, and we buy with an empty JSON body and no API key of the seller's, because a catalog listing " +
      "declares a URL, a price and a payee and nothing about the body or the credential. The 401s are almost " +
      "certainly us sending no key. So api.exa.ai/search was carrying a vet402 badge reading '10/10 settled · 0 " +
      "delivered' — a named company, in our own words, taking money and returning nothing. We could not show that. " +
      "Our own methodology already held the right rule and we had applied it too narrowly: it said a 400 from a URL " +
      "we could not have formed correctly is our limitation and not the seller's failure, but only for URLs still " +
      "carrying an unfilled path parameter.",
    action:
      "Found in our own review and changed the same day. The methodology rule now reads on the request rather than " +
      "on the URL — body and authentication header included — and settled attempts answering 4xx are published as " +
      "inconclusive: held, out of the denominator for delivered, and not counted against the seller. Nothing is " +
      "deleted and nothing is hidden: every row keeps its status and HTTP code on the endpoint's page, the count " +
      "ships as l1.inconclusive on /api/v1/observatory/state and as inconclusiveCount on the per-endpoint purchases " +
      "API, and the receipt badge now shows it beside settled and delivered. 5xx is deliberately not covered — a " +
      "server fault is not something the shape of our request explains. deliveryRatePct is now delivered over " +
      "settled minus inconclusive, so the attempts we cannot judge no longer weigh as if we had judged them.",
  },
  {
    date: "2026-09-05",
    subject: "Describing our purchases as covert when they were never covert",
    wrong:
      "The methodology page, the observatory state page, the FAQ and the machine-readable vocabulary all said L1 " +
      "purchases were made covertly. The implementation never did that. Every request in the pipeline — the unpaid " +
      "L0 probe, the unpaid read of the 402 challenge, and the paid request itself — has always sent a User-Agent " +
      "naming vet402 and linking to the methodology page (vet402-observatory-l0/1.0, " +
      "vet402-observatory-l0-recheck/1.0, vet402-observatory-l1/1.0, each with " +
      "+https://vet402.com/observatory/methodology). There is no rotation and no override. Three further things " +
      "would have given us away independently in any case: the payer addresses are one hop from the tx_hash column " +
      "of our own public export.csv, 44% of purchases land in the same UTC hour, and the priority host list and the " +
      "sweep window are published on the methodology page by name.",
    action:
      "Found in our own review and changed the same day: the word is gone from every public surface, replaced by " +
      "what the code does. Naming ourselves is the harder test, not the easier one — a seller that knows exactly " +
      "who is watching and still takes the payment without delivering has been measured under the best conditions " +
      "it will ever get. Anyone who wants to check the claim can: the User-Agent is in the request, and the strings " +
      "are in src/lib/observatory/l1-runner.ts and src/lib/observatory/l0-probe.ts.",
  },
  {
    date: "2026-09-05",
    subject: "How strong the evidence behind our own settled count is",
    wrong:
      "The observatory published one settled number, as if the 1,629 rows behind it rested on the same " +
      "evidence. They do not. Signature-nonce binding shipped at 2026-09-04 12:00 UTC; the 1,558 rows that " +
      "settled before it were confirmed on amount, payee, asset and chain, with nothing tying the transaction " +
      "to the purchase it was offered for. A seller holding several catalog entries at the same price and the " +
      "same payee could have answered with a transfer it had already received. We stated the binding as a " +
      "property of settled without saying when it started.",
    action:
      "Found in our own security audit (S-4 / S-17) and disclosed the same day. The count is unchanged: no row " +
      "was demoted or removed, because demoting one asserts that its transfer was not the purchased one and we " +
      "hold no evidence for that. What changed is that the strength is now printed beside the count — " +
      "settledNonceBound and settledAmountPayeeOnly on /api/v1/observatory/state, summing to l1.settled, with " +
      "the same split per chain and on the state page. The retroactive check we can run is the clock: of the " +
      "1,629 settled rows, 1,589 carry a settlement block time, and those ran from 1 second before the attempt " +
      "to 62 seconds after it, none outside a -5/+15 minute window. Duplicate settlement transactions across " +
      "rows: 0 (1,634 distinct hashes over 1,634 rows). Figures are the 2026-09-05 reading; the live ones are " +
      "on /observatory/state.",
  },
  {
    date: "2026-09-02",
    subject: "This site's own description of how often endpoints are probed",
    wrong:
      'The landing page and the observatory said every catalog-listed endpoint was "probed daily." ' +
      "That was not true. What ran daily was the catalog fetch; probes ran on a rolling schedule, and on " +
      "2026-09-01 only 2,750 of 14,662 active endpoints (18.8%) carried a probe from the previous 7 days. " +
      "The claim and our own published counter contradicted each other on the same page.",
    action:
      "Found in our own adversarial audit and changed the same day (commit a62072c, 2026-09-02 03:51 UTC). " +
      "The wording now states the mechanism and prints the measured share: the catalog is re-fetched daily, " +
      "endpoints are probed on a rolling schedule, and the page carries the current percentage of active " +
      "endpoints with a probe in the last 7 days. We also raised the cadence: that share was 68.8% of 15,312 " +
      "active endpoints on 2026-09-04 (reading at 09:00 UTC). That figure is a single reading and moves; the " +
      "live one is on /observatory/state, and it is printed here with its timestamp rather than left to read " +
      "as a standing property. An independent observatory, probe402, published the same finding " +
      "on 2026-09-03 from a 2026-09-01 reading. Their reading was correct.",
  },
];

/**
 * 1 行の描画。before / after は訂正の種類で形が違う——公開判定の訂正は
 * `publishedVerdict` を、台帳の昇格は `status` を持つ。片方しか読んでいなかった
 * ので、昇格 472 行が `— → —` と描かれていた（2026-09-04 外部監査 E・P1-11）。
 */
function stateOf(side: unknown): string {
  const v = side as { publishedVerdict?: string; status?: string; verifyReason?: string | null } | null;
  const head = v?.publishedVerdict ?? v?.status ?? "—";
  // 2026-09-29: 照合の理由だけが変わった行（status は同じ）。理由を添えないと「x → x」に見える。
  if (v && "verifyReason" in v) return `${head} (${v.verifyReason ?? "no reason"})`;
  return head;
}

function CorrectionTableRow({
  row,
  names,
}: {
  row: CorrectionRow;
  names: Map<string, string>;
}) {
  const before = stateOf(row.before);
  const after = stateOf(row.after);
  const name = names.get(row.subject_id) ?? row.subject_id.slice(0, 8);
  return (
    <tr>
      <td className="whitespace-nowrap">{row.created_at.slice(0, 16).replace("T", " ")}</td>
      <td className="max-w-[24rem] truncate">
        {row.subject_type === "endpoint" ? (
          <Link prefetch={false} href={`/observatory/e/${row.subject_id}`} className="underline" title={name}>
            {name}
          </Link>
        ) : (
          name
        )}
      </td>
      <td>{row.level}</td>
      <td className="whitespace-nowrap">
        <code>{before}</code> → <code>{after}</code>
      </td>
      <td>
        {row.reason}
        {/* 2026-09-29 監査 5 周目: settlement_backfill の経路（読み出し時の派生・API の settlement_path と同じ語）。 */}
        {row.settlement_path ? (
          <>
            {" · "}
            <code>{row.settlement_path}</code>
          </>
        ) : null}
      </td>
    </tr>
  );
}

/** 表に描くために読み込む行数（listCorrections の上限と同じ）。件数はこの値ではなく count(*) で数える。 */
const ROWS_FETCHED = CORRECTIONS_PAGE_MAX;

/**
 * 2026-09-04 にこの頁が「machine-recorded corrections」と呼んでいた行数。**当時の実数**で、
 * 今日の件数ではない（2026-09-19 再レビュー V3: ここは `rows.length` を使っていて、取得上限
 * 500 に張り付いた値を過去の事実として印字していた。当時の実数は 484）。
 */
const ROWS_IN_LOG_2026_09_04 = 484;

export default async function CorrectionsPage() {
  // 2026-09-02: §10 の訂正ログ（correction_log）はここで公開する。9/2 に path_template の
  // 訂正 12 件が入ったのに、この頁は手書きの定数だけを見て「0 件」と言っていた。
  const [rowsRead, totalsRead] = await Promise.all([
    readRecord(() => listCorrections({ limit: ROWS_FETCHED })),
    readRecord(() => countCorrectionsByReason()),
  ]);
  if (isRecordsUnread(rowsRead) || isRecordsUnread(totalsRead)) {
    return <PublicRecordsFailedPage title="Corrections" />;
  }
  const rows: CorrectionRow[] = rowsRead;
  const totals = totalsRead;
  // 2026-09-04 外部監査 E・P1-11: この表は 484 行を丸ごと "machine-recorded
  // corrections" と呼んでいたが、うち 472 行は settlement_backfill——
  // settle_claimed → settled という**想定内の昇格**で、誤りの訂正ではない。
  // しかも昇格行は before/after に publishedVerdict を持たないので、表には
  // 「— → —」と描かれていた。2 つは別のものなので、別の表にする。
  const verdictCorrections = rows.filter((r) => r.reason !== "settlement_backfill");
  const ledgerMoves = rows.filter((r) => r.reason === "settlement_backfill");
  // Decorative: endpoint display names in the correction table.
  const names = await readDecoration(
    () => getEndpointNames(rows.filter((r) => r.subject_type === "endpoint").map((r) => r.subject_id)),
    new Map<string, string>(),
  );
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  const breadcrumb = breadcrumbJsonLd([
    { name: "Home", path: "/" },
    { name: "Corrections", path: "/corrections" },
  ]);

  return (
    <main className="rfc-doc px-4 pt-8 pb-4 sm:px-6 md:px-8 md:pt-12">
      <article className="sheet sheet-wide">
        <WideColumn />
        <script
          type="application/ld+json"
          nonce={nonce}
          suppressHydrationWarning
          dangerouslySetInnerHTML={{ __html: safeJsonLd(breadcrumb) }}
        />
        <div className="doc-head doc-head-compact">
          <div className="doc-head-col">
            <span>Independent Measurement</span>
            <span>Register: corrections issued</span>
            <span>
              {/* この頁のシアン1点。発行済みの件数という事実。
                  2026-09-04 監査 E・P1-11: 見出しは 1、本文は 484 と、同じ頁で
                  別の数を名乗っていた。訂正の件数（散文 + 機械）に統一し、
                  昇格は訂正ではないので別に数える。 */}
              Corrections:{" "}
              <span className="text-signal">{CORRECTIONS.length + totals.verdictChanges}</span>{" "}
              · Ledger status changes: {totals.settlementBackfill.toLocaleString()}
            </span>
          </div>
          <div className="doc-head-col">
            <span>vet402</span>
            <span>No silent edits, no silent removals</span>
            <span>Aggregate and per-subject</span>
          </div>
        </div>

        <h1 className="doc-title mt-8">Corrections</h1>
        <div className="rule-double mx-auto mt-6 w-full max-w-[34ch]" />

        <div className="mt-8 flex flex-col gap-1 sm:flex-row sm:gap-0">
          <p className="shrink-0 text-brand-deep sm:w-[10ch]">Abstract</p>
          {/* 2026-08-14 (legal compliance audit, B-1): 旧文は "Nothing is removed
              from this list once it is on it."——絶対の append-only 宣言だった。
              GDPR Art.17/18/21 の検証済みリクエストに対して「絶対に消さない」は
              単体では拒否の正当根拠にならない。残すのは誠実さの核（自己都合の
              無音書換え・削除をしない）だけで、データ主体の権利は honor する
              運用へ改める。処理の実体は Privacy の scored-third-parties 節。 */}
          <p className="min-w-0 max-w-[62ch] text-brand">
            When vet402 publishes something about an address and gets it wrong, the correction is
            published here with what was wrong and what changed. We never silently edit or silently
            remove an entry to make ourselves look better. What we will do is honor verified
            data-protection requests: an entry can be restricted or annotated — see 2.4 below — but
            the log is never quietly rewritten as if a mistake had not happened.
          </p>
        </div>

        {/* 2026-09-29 監査 5 周目（データ記者）: 見出しの 2 つの数が何を数えているかを頁に書く。
            API の total（?reason= で絞る）と同じ定義で、読み手が数え直せる。 */}
        <p className="doc-note mt-6 max-w-[64ch]">
          How the two counts in the header are counted: <strong>Corrections</strong> is the
          hand-written entries in section 1 plus the rows of the correction log whose reason is not{" "}
          <code>settlement_backfill</code>; <strong>Ledger status changes</strong> is the rows whose
          reason is <code>settlement_backfill</code>. Both are <code>count(*)</code> over the whole
          log, not the rows drawn on this page. To recount them, read{" "}
          <code>/api/v1/observatory/corrections?reason=settlement_backfill</code>: its{" "}
          <code>total</code> is the second number, and following <code>page.nextCursor</code> back
          as <code>?cursor=</code> ({ROWS_FETCHED.toLocaleString()} rows a page) pages back to the
          first row.
        </p>

        {/* ===== 1. The log ===== */}
        <h2 className="sec-head">
          <span className="sec-no">1.</span>
          <span>Issued corrections</span>
        </h2>

        {verdictCorrections.length > 0 ? (
          <>
            <p className="doc-p">
              {totals.verdictChanges.toLocaleString()} machine-recorded correction
              {totals.verdictChanges === 1 ? "" : "s"} to a <em>published</em> observatory verdict
              (product spec §10) — a verdict we had put on a public page and then had to take back.
              Newest first. The same rows are served at{" "}
              <code>/api/v1/observatory/corrections</code>.
            </p>
            {/* 2026-09-19 レビュー W7: 表は読み込んだ ROWS_FETCHED 行の中の分しか描けない。
                見出しの件数（count(*)）と表の行数が食い違うときは、そう書く。 */}
            {totals.verdictChanges > verdictCorrections.length && (
              <p className="doc-note mt-3">
                {verdictCorrections.length.toLocaleString()} of them are in the newest{" "}
                {ROWS_FETCHED.toLocaleString()} log rows and are drawn below. The complete log is at{" "}
                <code>/api/v1/observatory/corrections</code>, paged back with <code>?cursor=</code>.
              </p>
            )}
            <div className="mt-4 overflow-x-auto">
              <table className="fact-table">
                <caption className="sr-only">
                  Machine-recorded corrections to published verdicts, newest first
                </caption>
                <thead>
                  <tr>
                    <th scope="col">Recorded (UTC)</th>
                    <th scope="col">Subject</th>
                    <th scope="col">Level</th>
                    <th scope="col">Before → after</th>
                    <th scope="col">Reason</th>
                  </tr>
                </thead>
                <tbody>
                  {verdictCorrections.map((r) => (
                    <CorrectionTableRow key={r.id} row={r} names={names} />
                  ))}
                </tbody>
              </table>
            </div>
          </>
        ) : null}

        {CORRECTIONS.length === 0 && verdictCorrections.length === 0 ? (
          <div className="dashbox mt-6 max-w-[64ch]">
            <p className="doc-caption">Empty log</p>
            <p className="mt-3 text-brand">No corrections have been issued yet.</p>
            <p className="doc-note mt-3">
              This is the count, not a claim about our accuracy: the product is in closed beta and
              the volume of published verdicts about named addresses is still small. The page exists
              before the first entry for the same reason{" "}
              <Link href="/accuracy" className="doc-link">
                the accuracy ledger
              </Link>{" "}
              published its methodology before it had numbers &mdash; a log that appears only once
              there is something flattering to put in it is not a log.
            </p>
          </div>
        ) : (
          <div className="mt-6 divide-y divide-hair border-t border-brand-deep">
            {CORRECTIONS.map((entry) => (
              <div key={`${entry.date}-${entry.subject}`} className="py-5">
                <p className="text-[0.8125rem] text-brand-lift">{entry.date}</p>
                <p className="mt-1 font-semibold text-brand-deep [overflow-wrap:anywhere]">
                  {entry.subject}
                </p>
                <p className="mt-2 max-w-[64ch] text-brand">
                  <strong>What was wrong.</strong> {entry.wrong}
                </p>
                <p className="mt-2 max-w-[64ch] text-brand">
                  <strong>What changed.</strong> {entry.action}
                </p>
              </div>
            ))}
          </div>
        )}

        {/* ===== 1b. 昇格（訂正ではない） ===== */}
        {ledgerMoves.length > 0 && (
          <>
            <h2 className="sec-head">
              <span className="sec-no">1b.</span>
              <span>Ledger status changes: recorded here, but not corrections</span>
            </h2>
            <p className="doc-p">
              {totals.settlementBackfill.toLocaleString()} row
              {totals.settlementBackfill === 1 ? "" : "s"} where a purchase moved up or down the
              ledger on on-chain evidence. Several paths lead here; the{" "}
              <strong>Before → after</strong> column shows the move and the <strong>Reason</strong>{" "}
              column names the path (<code>settlement_path</code> in the API, worked out from before
              and after when the row is read).{" "}
              <strong>One:</strong> the seller asserted a settlement we had not re-read, so the row
              waited at <code>settle_claimed</code> until we read the chain — finding the transfer
              moves it to <code>settled</code>, and failing to find it moves it to{" "}
              <code>settle_claim_refuted</code>, which is a row against the seller and is
              recorded here too. <strong>Two:</strong> the seller named no usable transaction and
              the row waited at <code>settle_failed</code>, <code>delivered_no_receipt</code> or{" "}
              <code>settle_claimed_unverifiable</code>; vet402&apos;s own settlement index then
              found a transfer from our payer to that endpoint&apos;s payee, for the expected
              amount, inside the attempt window, which no other purchase could be claiming. Such a
              row is linked at <code>settle_claimed</code>, not at <code>settled</code>: a transfer
              that fits is not a proof that it belongs to this purchase, so it goes through the same
              on-chain verifier as any seller-asserted row before the ledger calls it settled.{" "}
              <strong>Three:</strong> that verifier could not confirm the linked transfer belonged
              to that purchase, so we take our own guess back — the row returns to the status it
              held before we touched it, the transaction vet402 had attached is removed, and the
              seller is not refuted for a link vet402 made. <strong>Four</strong>{" "}
              (<code>seller_named_tx_promoted</code>): the seller <em>did</em> name a transaction in
              its payment response but its receipt did not say success, so the row sat at{" "}
              <code>delivered_no_receipt</code> or <code>settle_failed</code> with that hash; it is
              moved to <code>settle_claimed</code> with the seller&apos;s own hash unchanged (before and
              after carry the same hash) and verified as the seller&apos;s claim, which is why the
              ledger export keeps <code>settlement_source</code> <code>seller_claim</code> for it. If
              that hash does not verify, the row goes back to where it was (
              <code>seller_named_tx_declined</code>) and the seller, who had said it did not settle,
              is not refuted. The reason the verifier gave is
              published on the row itself, as <code>after.lateLinkWithdrawn</code>; a missing
              signature binding is one of several, and the row names which one rather than this
              paragraph guessing. So this table is not only good news about
              us: it records the pipeline finishing its job, and it records vet402 withdrawing its
              own inference. They are written to the same append-only log so the path
              from claim to confirmation is auditable, and they are listed separately here because
              counting them as corrections would inflate our own error count and bury the{" "}
              {totals.verdictChanges.toLocaleString()} entries above. Until 2026-09-04 this page
              called all {ROWS_IN_LOG_2026_09_04.toLocaleString()} of them
              &ldquo;machine-recorded corrections&rdquo; and drew every row as{" "}
              <code>— → —</code>, because a ledger status change carries a <code>status</code>, not
              a <code>publishedVerdict</code>.
            </p>
            <div className="mt-4 overflow-x-auto">
              <table className="fact-table">
                <caption className="sr-only">
                  Ledger status changes, newest first
                </caption>
                <thead>
                  <tr>
                    <th scope="col">Recorded (UTC)</th>
                    <th scope="col">Subject</th>
                    <th scope="col">Level</th>
                    <th scope="col">Before → after</th>
                    <th scope="col">Reason</th>
                  </tr>
                </thead>
                <tbody>
                  {ledgerMoves.slice(0, 100).map((r) => (
                    <CorrectionTableRow key={r.id} row={r} names={names} />
                  ))}
                </tbody>
              </table>
            </div>
            {totals.settlementBackfill > 100 && (
              <p className="doc-note mt-3">
                Newest 100 of {totals.settlementBackfill.toLocaleString()} shown. The complete log is at{" "}
                <code>/api/v1/observatory/corrections?reason=settlement_backfill</code>, paged back with{" "}
                <code>?cursor=</code>.
              </p>
            )}
          </>
        )}

        {/* ===== 2. What gets logged ===== */}
        <h2 className="sec-head">
          <span className="sec-no">2.</span>
          <span>What lands here, and what does not</span>
        </h2>

        <div className="mt-6 space-y-5">
          <div className="flex gap-4">
            <span className="w-[4ch] shrink-0 text-brand-lift">2.1</span>
            <p className="min-w-0 max-w-[64ch] text-brand">
              <strong>A fact vet402 got wrong, and fixed.</strong> If vet402 published something about an
              address that was not true &mdash; a mis-read signal, a mis-attributed wallet, a stale
              input treated as current &mdash; the correction and the re-score are logged, whether
              the challenge came from a customer or from a stranger.
            </p>
          </div>
          <div className="flex gap-4">
            <span className="w-[4ch] shrink-0 text-brand-lift">2.2</span>
            <p className="min-w-0 max-w-[64ch] text-brand">
              <strong>Not: a score that moved on its own.</strong> Scores change constantly as
              on-chain behavior changes. That is the instrument working, not a correction, and
              logging it would bury the entries that matter.
            </p>
          </div>
          <div className="flex gap-4">
            <span className="w-[4ch] shrink-0 text-brand-lift">2.3</span>
            <p className="min-w-0 max-w-[64ch] text-brand">
              <strong>Not: a disagreement vet402 did not concede.</strong> A score is vet402&apos;s opinion and
              sometimes we will disagree with the person challenging it. Those are answered
              directly, in writing, and are not corrections. The route stays open either way.
            </p>
          </div>
          <div className="flex gap-4">
            <span className="w-[4ch] shrink-0 text-brand-lift">2.4</span>
            <p className="min-w-0 max-w-[64ch] text-brand">
              <strong>Data-protection requests are honored. They are not logged away.</strong> If an entry
              names an address that is personal data about you, you can ask us to erase it or to
              restrict it, and we weigh each request individually — the grounds and the process are
              in{" "}
              <Link href="/legal/privacy#scored-third-parties" className="doc-link">
                the privacy policy
              </Link>
              . Where a request is granted in part, the entry is restricted or annotated in place
              rather than silently deleted: the log keeps the fact that a correction was issued,
              without continuing to publish data we no longer have grounds to publish. Every entry
              here states what we verified, in factual terms and with its date; the log does not
              brand anyone a fraudster.
            </p>
          </div>
        </div>

        {/* ===== 3. How to get one ===== */}
        <h2 className="sec-head">
          <span className="sec-no">3.</span>
          <span>If you think a score about you is wrong</span>
        </h2>
        <p className="doc-p">
          You do not need an account, an API key, a payment, or a lawyer to challenge a score. Two
          routes, both free: prove control of the address by signing our canonical message and
          posting it to <code className="break-all text-brand-deep">/api/v1/payees/verify</code>, or
          write to{" "}
          <a className="doc-link" href={SUPPORT_MAILTO}>
            {SUPPORT_EMAIL}
          </a>{" "}
          with the address and what you think is wrong. One person reads that inbox and will
          acknowledge within 5 business days.{" "}
          <Link href="/legal/terms#corrections" className="doc-link">
            Section 8 of the Terms of Service
          </Link>{" "}
          is the full text of both.
        </p>

        <p className="mt-8 text-[0.8125rem]">
          <Link href="/accuracy" className="doc-link">
            Measured accuracy
          </Link>
          <span aria-hidden="true" className="mx-2 text-brand-lift">
            ·
          </span>
          <Link href="/payee" className="doc-link">
            Verify a payee
          </Link>
          <span aria-hidden="true" className="mx-2 text-brand-lift">
            ·
          </span>
          <Link href="/legal/terms#corrections" className="doc-link">
            Terms of Service, section 8
          </Link>
        </p>
      </article>
    </main>
  );
}
