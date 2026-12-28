import type { Metadata } from "next";
import { PREPAID_PACKS, prepaidConfigured, prepaidPackPriceLabel } from "@/lib/billing/plans";
import { headers } from "next/headers";
import { SUPPORT_EMAIL, SUPPORT_MAILTO } from "@/lib/support";
import { pageMetadata, breadcrumbJsonLd } from "@/lib/seo";
import { ASYNC_FINAL_FAILURE_CONDITION_TEXT } from "@/lib/decision/rules-text";
import { safeJsonLd } from "@/lib/util/json-ld";
import { formDisputeQueueSentence } from "@/lib/observatory/dispute-ack";
import { l0ProbeScheduleLabel } from "@/lib/observatory/l0-schedule";
import { LEGAL_TERMS_PRIVACY_DISPLAY } from "@/lib/legal/document-dates";
import { ASYNC_RESULT_CONTENT_RULES_ROW, ASYNC_RESULT_RULES_ROW } from "@/lib/decision/rules-version";
import { PRIORITY_RETEST_FREE_PATH, PRIORITY_RETEST_PAUSED, priorityRetestPriceLabel } from "@/lib/observatory/priority-retest-price";

/**
 * Terms of Service.
 *
 * 2026-08-06 (L4 legal review). Sections 0-5 were the whole document and left
 * three gaps that mattered more for vet402 (then named Vouch) than for a
 * normal B2B API:
 *
 *  1. No governing law, no venue, no dispute process at all.
 *  2. Liability was one sentence ("not liable for losses arising from
 *     reliance on trust scores") with no cap and no damage types named, and
 *     there was no indemnity.
 *  3. Nothing addressed non-customers. This is the structural one. Section 2
 *     puts the allow/warn/block decision on the customer, but section 2 only
 *     binds the customer. The people most likely to be hurt by a wrong score
 *     — a payee wrongly BLOCKed out of a payment, or someone defrauded after
 *     a wrong ALLOW — have no contract with us, so no contractual disclaimer
 *     reaches them. /faq advertises both directions of use, so this is not
 *     hypothetical. Sections 6-8 below address it directly: scores are stated
 *     as opinion rather than as fact about a person, third-party beneficiary
 *     status is disclaimed, no duty of care is assumed toward non-customers,
 *     and — the part that actually reduces the risk rather than just
 *     disclaiming it — a free, key-less correction route is published for
 *     anyone who thinks a score about them is wrong.
 *
 * Voice follows Verilot's ToS (same operator): plain English that explains
 * why a clause exists rather than reciting boilerplate. Existing section
 * numbers 0-5 are unchanged so anything citing them still resolves; the new
 * material is appended as 6-12.
 */

// 2026-08-13 [m2] の続き: /legal/notice にだけ固有 title を付け、同じ legal/
// 配下の terms と privacy を取り残していた。この2枚は既定の SITE_TITLE を
// 名乗るので、タブ・検索結果・ブックマークのどこでも他ページと区別が付かない。
// template が " | vet402" を付けるので、ここではサフィックスを書かない。
export const metadata: Metadata = pageMetadata({
  title: "Terms of Service",
  description:
    "Terms of service for the vet402 verification API, including how scores may be used and the free correction route for anyone who believes a score about them is wrong.",
  path: "/legal/terms",
});

export default async function TermsPage() {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  const breadcrumb = breadcrumbJsonLd([
    { name: "Home", path: "/" },
    { name: "Terms of Service", path: "/legal/terms" },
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
            <span>Instrument: terms of service</span>
            <span>
              {/* この頁のシアン1点。改訂日という事実。 */}
              Revision: <span className="text-signal">{LEGAL_TERMS_PRIVACY_DISPLAY}</span>
            </span>
          </div>
          <div className="doc-head-col">
            <span>vet402</span>
            <span>x402 Economy</span>
            <span>{LEGAL_TERMS_PRIVACY_DISPLAY}</span>
          </div>
        </div>
        <h1 className="doc-title mt-8">Terms of Service</h1>
        <div className="rule-double mx-auto mt-6 w-full max-w-[34ch]" />
        <p className="doc-note text-center">Last updated: {LEGAL_TERMS_PRIVACY_DISPLAY}</p>

        <section className="space-y-2">
          <h2 className="sec-head">
            <span className="sec-no">0.</span>
            <span>Who can use vet402</span>
          </h2>
          <p>
            vet402 (formerly Vouch) publishes measurements and scores for agent and service operators who
            integrate them into their own products. Anyone can create a free account. Paid plans are for business use; where consumer law applies, it prevails.
            See the{" "}
            <a className="doc-link" href="/legal/notice">
              Legal Notice
            </a>{" "}
            for operator and contact information.
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="sec-head">
            <span className="sec-no">1.</span>
            <span>Service</span>
          </h2>
          <p>
            vet402 buys from x402 endpoints with its own funds and publishes what happened, as
            measurement records (L0–L2) with their evidence. Through its API it also returns a resource
            decision (ALLOW, WARN or BLOCK from the L0–L2 records). A separate 0–100 score with its own
            recommendation is an older opinion signal. All of these are for informational purposes only. None is a guarantee, credit
            assessment, investment advice, or legal certification.
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="sec-head">
            <span className="sec-no">2.</span>
            <span>Your responsibility</span>
          </h2>
          <p>
            You are solely responsible for decisions to allow, warn, or block agents or wallets
            based on vet402 output. Final access control remains with you.
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="sec-head">
            <span className="sec-no">3.</span>
            <span>API keys</span>
          </h2>
          <p>
            Keep API keys confidential. You are responsible for usage under your account, including
            quota consumption across all keys you create.
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="sec-head">
            <span className="sec-no">4.</span>
            <span>Acceptable use</span>
          </h2>
          <p>
            Do not abuse the API, attempt to circumvent rate limits, or use the service for unlawful
            activity. vet402 may suspend accounts that violate these terms.
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="sec-head">
            <span className="sec-no">5.</span>
            <span>Disclaimer</span>
          </h2>
          <p>
            The service is provided &quot;as is&quot; and &quot;as available,&quot; without
            warranties of any kind, express or implied, including accuracy, completeness,
            merchantability, or fitness for a particular purpose. Scores are computed from public
            on-chain data and third-party sources vet402 does not control, which can be incomplete,
            delayed, throttled, or wrong. Nothing vet402 publishes about how well the scores have
            performed in the past — including the figures on{" "}
            <a className="doc-link" href="/accuracy">
              /accuracy
            </a>{" "}
            — is a promise about how they will perform on your traffic. What vet402 will and will not
            pay for if something goes wrong is in section 9.
          </p>
        </section>

        {/* --- 6-8: the non-customer sections. See the file header for why. --- */}

        <section className="space-y-2">
          <h2 className="sec-head">
            <span className="sec-no">6.</span>
            <span>What a score is — and what it is not</span>
          </h2>
          <p>
            A vet402 score is vet402&apos;s <strong>opinion</strong>, expressed as a number and a
            recommendation, about the risk profile of a blockchain address or an ERC-8004 agent
            identifier, based on data that is already public on-chain. It is not a statement of fact
            about any person or business, and it is not an accusation. A low score does not say
            that anyone is a fraudster, a criminal, insolvent, or untrustworthy as a person; it says
            that the public record attached to that address, read through vet402&apos;s published
            methodology, looks risky to vet402 on the day vet402 read it.
          </p>
          {/* 2026-08-14 (B-2 暫定実装): 意見と事実の区別を運用方針として明文化。
              意見は検証可能な事実的根拠（オンチェーン記録＋公開手法）に立脚し、
              評価語(fraud/scam等)を人への事実断定として発しない。confirmed_fraud
              等のラベルは outcome-writer.ts の実態（顧客報告/自動検出の分類）に
              即して記述——裁定的認定と誤読されないように。 */}
          <p>
            The opinion is not free-floating: every verdict rests on <strong>verifiable factual
            grounds</strong> — the on-chain record vet402 reads, which anyone can re-read, and the
            methodology vet402 publishes at{" "}
            <a className="doc-link" href="/observatory/methodology">
              /observatory/methodology
            </a>
            . vet402&apos;s policy is to state the underlying facts as facts, the assessment as an
            assessment, and never to assert an evaluative label: &quot;fraud,&quot;
            &quot;scam,&quot; or anything like them, as a statement of fact about a person. Where
            a category label such as <code className="text-brand-deep">confirmed_fraud</code>{" "}
            appears in vet402&apos;s data or API, it is the name of an outcome category, how the customer
            who ran the transaction reported it, or what an automated on-chain pattern check
            recorded, kept to measure vet402&apos;s own accuracy. It is not a finding by vet402 that anyone
            committed fraud, and it must not be quoted as one. Every published verdict carries the
            same free, key-less challenge route (section 8), and corrections are published openly
            on{" "}
            <a className="doc-link" href="/corrections">
              /corrections
            </a>
            .
          </p>
          <p>
            A score is also not identity verification, KYC/AML screening, a sanctions check, a
            credit assessment, a background check, or any kind of certification or accreditation.
            Addresses are pseudonymous: the same address may be controlled by different parties over
            time, one party may control many addresses, and vet402 generally does not know who is behind
            any of them.
          </p>
          <p>
            vet402&apos;s methodology uses public lists — including the US Treasury OFAC list of sanctioned
            digital-currency addresses — as one benchmark of known-bad addresses to measure vet402&apos;s
            scoring against. Using that list as a benchmark is not vet402 making a sanctions
            determination: vet402 does not decide who is on it, vet402 does not screen for sanctions compliance,
            and a low score or a BLOCK is not a statement that an address is sanctioned or that
            transacting with it is unlawful. If you have a sanctions- or AML-compliance obligation,
            meet it with a service built and licensed for that purpose; vet402 is not one.
          </p>
          <p>
            ALLOW, WARN, and BLOCK are <strong>recommendations to the customer who asked</strong>,
            not instructions and not decisions. vet402 never accepts, refuses, delays, or reverses
            anyone&apos;s payment — vet402 takes no custody of customer funds, holds no signing authority
            over any key of yours, and has no place in your transaction. (vet402 does spend its
            own funds: the observatory buys from x402 endpoints with an operator wallet to produce
            the settle-through record. That is vet402&apos;s money and vet402&apos;s transaction, never yours.) If a payment of yours was refused, or accepted and then went wrong, the
            decision was made by the business you were transacting with, applying its own policy.
            Section 2 puts that responsibility on vet402&apos;s customers in so many words, and vet402 is
            repeating it here so that it is legible to someone who is not vet402&apos;s customer and never
            agreed to these terms. This describes the checks, the records, and the paid calls. It does not
            describe vet402 Protect, a separate product in which a payment waits in a smart contract until it
            is released or returned.
          </p>
          <p>
            vet402&apos;s methodology is published at{" "}
            <a className="doc-link" href="/observatory/methodology">
              /observatory/methodology
            </a>
            , and vet402&apos;s own measured error rates, including the false positives that make vet402 look
            bad, at{" "}
            <a className="doc-link" href="/accuracy">
              /accuracy
            </a>
            . vet402 publishes them because a score that presents itself as infallible is the more
            dangerous product.
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="sec-head">
            <span className="sec-no">7.</span>
            <span>No third-party beneficiaries, and no duty to non-customers</span>
          </h2>
          <p>
            These terms are an agreement between vet402 and its customer. A customer is the person or
            business that holds an API key, or that paid vet402 for a seller plan, for Pro, or for a single
            call, with or without an API key. Nobody else acquires rights under them. In particular, a person or business that is
            <em> scored</em> by vet402, or that is on the other side of a transaction where
            vet402&apos;s customer used vet402, is not a party to this agreement and is not an intended third-party
            beneficiary of it. vet402&apos;s customers cannot promise, on vet402&apos;s behalf, that a score is accurate,
            current, or fit for anything.
          </p>
          <p>
            To the fullest extent permitted by applicable law, vet402 does not accept and does not assume a
            duty of care toward people who are not its customers. vet402 does not investigate the parties
            behind the addresses it scores, it does not adjudicate disputes between a payer and a
            payee, and it does not undertake to protect any particular party from loss. If you are not
            vet402&apos;s customer and a score affected you, vet402&apos;s undertaking to you is the correction route in
            section 8 — a real one, free and open to anyone — and not an assurance of any outcome.
          </p>
          <p>
            Nothing in this section is an attempt to escape liability for vet402&apos;s own fraud,
            intentional misconduct, or gross negligence, or for anything that applicable law does
            not allow to be excluded. Those remain exactly where the law puts them.
          </p>
        </section>

        {/* 2026-08-13 UX監査R1 [C7]: 異議申立の入口は UI のどこにも無く、唯一の
            記述がこの §8（全文の27%地点）だった。LP §3.3 / /payee/:address /
            /faq / /accuracy / /corrections から名指しで飛べるように id を付ける。
            id は節番号ではなく "corrections" — 節が繰り上がってもリンクが
            死なないため。 */}
        <section id="corrections" className="scroll-mt-24 space-y-2">
          <h2 className="sec-head">
            <span className="sec-no">8.</span>
            <span>If you think a score about you is wrong</span>
          </h2>
          <p>
            You do not need an account, an API key, a payment, or a lawyer to challenge a score. Two
            routes, both free:
          </p>
          <ul className="list-disc space-y-2 pl-5">
            <li>
              <strong>Prove control of the address.</strong> Sign vet402&apos;s canonical message with the
              wallet in question and{" "}
              <code className="text-brand-deep">POST /api/v1/payees/verify</code>. A valid
              signature is the proof — no key required, no charge. That marks the address as
              &quot;address control verified&quot; — it proves you control the wallet, nothing more —
              publishes a profile at{" "}
              <code className="text-brand-deep">/payee/&lt;address&gt;</code>. The score does not
              change because of it.{" "}
              <a className="doc-link" href="/docs/api">
                The API reference
              </a>{" "}
              shows the exact request, and a GET on the same path returns the message to sign before
              you attempt anything.
            </li>
            <li>
              <strong>Or just email vet402.</strong> Write to{" "}
              <a className="doc-link" href={SUPPORT_MAILTO}>
                {SUPPORT_EMAIL}
              </a>{" "}
              with the address and what you think is wrong. One person reads that inbox. vet402 will
              acknowledge within 5 business days (Japan time). vet402 cannot promise to change a score —
              it is vet402&apos;s opinion, and sometimes vet402 will disagree with you — but vet402 will look, it will
              tell you what it concluded, and if vet402 got a fact wrong vet402 will fix it and re-score.
            </li>
          </ul>
          {/* 2026-09-02: endpoint 記録（L0–L2）への異議の経路。上の 2 経路は score 用。 */}
          <p>
            <strong>Endpoint records are separate from scores</strong> and have their own route:
            every record page under{" "}
            <code className="text-brand-deep">/observatory/e/</code> ends with a{" "}
            <em>Dispute this record</em> form. Send your email address and what you believe is wrong
            (20–2,000 characters); you receive a receipt number, and one person reads it and tells
            you what vet402 concluded. Records are never deleted on dispute. If the measurement was
            wrong, the correction is published with the same weight as the record; if it was right,
            the record stands and vet402 says so. If you control the endpoint&apos;s receiving address,
            you can also sign the dispute (
            <code className="text-brand-deep">POST /api/v1/observatory/disputes</code>), which
            triggers a re-measurement through the normal publication gate.
          </p>
          <p>
            If you intend to bring a claim about a score, please use one of those routes first and
            give vet402 30 days. This is not a waiver of any right and it does not stop any clock that
            the law is running; it is a request, because most of these are fixable in an afternoon
            and neither party wants the alternative.
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="sec-head">
            <span className="sec-no">9.</span>
            <span>Limitation of liability</span>
          </h2>
          <p>
            To the fullest extent permitted by applicable law, vet402 is not liable for indirect,
            incidental, special, consequential, exemplary, or punitive damages, or for lost profits,
            lost revenue, lost or corrupted data, lost business, business interruption, loss of
            goodwill or reputation, or the cost of substitute services — whether the claim is
            framed in contract, in tort (including negligence), or otherwise, and whether or not vet402
            was told such damages were possible. This includes losses from a payment you accepted
            after an ALLOW, a payment or counterparty you turned away after a WARN or BLOCK, and
            funds sent to a wallet that scored well and misbehaved anyway.
          </p>
          <p>
            vet402&apos;s total liability for all claims relating to vet402, taken together, will not exceed
            the greater of (a) the amount you paid vet402 for the service in the twelve months before
            the claim and (b) US$100 (or its equivalent in Japanese yen). On the Free plan (a) is
            zero, so the US$100 floor is what applies. On Pro that ceiling is at most US$588, and on
            Scale at most US$2,388. For a seller plan, and for a single paid call made without an API key,
            (a) is counted in the same way: what you paid vet402 for that service in the twelve months before
            the claim.
          </p>
          <p>
            vet402 would rather state that plainly than bury it. vet402 is run by one person and priced
            between US$0 and US$199 a month; it cannot carry exposure larger than the revenue an
            account actually produced, and pretending otherwise would be a promise it could not
            keep. Size your reliance accordingly: if a single wrong verdict would cost you more than
            the cap, vet402 should be one input into your decision and not the decision. If you need
            cover beyond this, talk to vet402 <em>before</em> you build it into a payment path — the
            answer may be no, but you will have it in writing and in advance.
          </p>
          <p>
            Nothing in these terms limits or excludes liability that cannot be limited or excluded
            under the law that applies to you — including liability for fraud or fraudulent
            misrepresentation, for vet402&apos;s own intentional misconduct or gross negligence, or for death
            or personal injury. Section 0 allows anyone a free account and treats paid plans as for
            business use. This section is written with paid business use in mind. If mandatory
            consumer-protection rules nonetheless apply to you, they apply whether or not this
            document says so, and this section takes effect only as far as those rules allow.
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="sec-head">
            <span className="sec-no">10.</span>
            <span>Your responsibility to vet402</span>
          </h2>
          <p>
            If a third party brings a claim against vet402 because of how you used vet402 — because you
            used it unlawfully or in breach of these terms, because you presented a score as
            something it is not (a certification, a fraud determination, a KYC or sanctions result,
            a statement of fact about a person), because you republished or resold score output in a
            way these terms do not permit, or because of a decision you made to allow, warn, or
            block someone — you agree to cover the direct costs vet402 reasonably incurs from that claim,
            including reasonable legal fees. This does not apply to anything caused by vet402&apos;s own act
            or omission, and it is limited to what applicable law allows. vet402 will tell you promptly
            about any such claim, will not settle it without asking you first, and will let you take
            over the defense if you want it.
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="sec-head">
            <span className="sec-no">11.</span>
            <span>Governing law, venue, and language</span>
          </h2>
          <p>
            These terms, and any dispute arising out of them or out of your use of vet402 — including
            non-contractual disputes — are governed by the laws of Japan, without regard to
            conflict-of-law rules. That is because the operator named in the{" "}
            <a className="doc-link" href="/legal/notice">
              Legal Notice
            </a>{" "}
            is based in Japan; the product being about on-chain payments between parties anywhere
            in the world does not change where its operator sits.
          </p>
          <p>
            For any dispute that reaches a court, the Japanese district court with jurisdiction over
            the operator&apos;s principal place of business will be the exclusive court of first
            instance. Section 0 allows anyone a free account and treats paid plans as for business
            use. This clause is written with paid business use in mind. If you are somehow using
            vet402 in a capacity where mandatory local rules give you a forum in your
            own country, those rules apply on their own terms regardless of this clause. If you need
            to know the specific court by name before you can approve vet402 internally, ask vet402 by
            email and vet402 will tell you in writing.
          </p>
          <p>
            Before starting formal proceedings, please email vet402 and give it 30 days to sort it out.
            One person reads that inbox and answers. These terms contain no mandatory arbitration
            clause and no class-action waiver — vet402 is not asking you to sign away a forum.
          </p>
          <p>These terms are written in English, and the English text governs.</p>
        </section>

        <section className="space-y-2">
          <h2 className="sec-head">
            <span className="sec-no">12.</span>
            <span>Changes, and the rest</span>
          </h2>
          <p>
            vet402 may update these terms as the product changes. Material changes will be reflected on
            this page with an updated date before they take effect; continuing to use vet402 after
            that means the updated terms apply. If any part of these terms turns out to be
            unenforceable, the rest stays in force and that part is read as narrowly as needed to
            make it valid. If vet402 does not enforce something immediately, it has not given it up.
            Sections 5 through 11, and sections 13 through 16, survive after you stop using the
            service. Together with the{" "}
            <a className="doc-link" href="/legal/privacy">
              Privacy Policy
            </a>
            , these terms are the whole agreement between you and vet402 about vet402. You may not
            transfer your rights under them; vet402 may transfer its rights if the project moves to a company
            or is acquired, and vet402 will say so on this page if that happens.
          </p>
          <p>
            Questions about these terms? Email{" "}
            <a className="doc-link" href={SUPPORT_MAILTO}>
              {SUPPORT_EMAIL}
            </a>
            .
          </p>
        </section>

        {/* --- 13-15: verification results (added 2026-08-13 with the vet402
            rename). A verification result is a record of a measurement, not an
            opinion like a score, so it gets its own sections: what a result is
            (13), decisions it must not be used for (14), and the badge license
            (15). Section numbers 0-12 above are unchanged. --- */}

        <section className="space-y-2">
          <h2 className="sec-head">
            <span className="sec-no">13.</span>
            <span>Verification results — what they are, and what they are not</span>
          </h2>
          <p>
            Alongside trust scores, vet402 publishes verification results for x402 endpoints. A
            verification result is different in kind from a score, so it gets its own section. A
            score is vet402&apos;s opinion (section 6). A verification result is a record of a measurement:
            at the moment shown on the result, vet402 paid the endpoint&apos;s published price with
            real funds, following vet402&apos;s published methodology, and vet402 recorded what happened. vet402
            publishes the record, the transaction hash, and the timestamp, and it describes what it
            observed in plain factual terms.
          </p>
          <p>
            A verification result is a snapshot, and only a snapshot. It states what that endpoint
            did at the recorded time, measured the recorded way. It is not a statement about what
            the endpoint is doing now, will do tomorrow, or did for anyone else. It is not a
            representation or warranty of the operator&apos;s reliability, solvency, honesty, or
            future performance, and it is not an endorsement of, or a recommendation to transact
            with, anyone.
          </p>
          {/* 2026-09-04 外部監査 E・P1-6: この節の pass/fail の定義は L1（品が届いたか）
              だったが、観測所が pass/fail という語を使うのは L0（壁が答えるか）である。
              語が同じで意味が違う状態を放置していた。層ごとに語を分ける。 */}
          <p>
            The published words belong to a specific layer, and they do not mean the same thing.{" "}
            <strong>pass</strong> and <strong>fail</strong> are L0 words: pass means the payment
            wall answered a valid <code>402</code> challenge consistent with what the catalog
            declares, and fail means it contradicted that on two or more consecutive probes. L0
            says nothing about whether the endpoint delivers anything, because nothing was
            purchased. What happened when vet402 did pay is L1, and L1 has its own words —{" "}
            <strong>settled</strong> (vet402 re-reads the transfer on-chain), <strong>delivered</strong>{" "}
            (settled and the paid request answered <code>2xx</code> other than <code>202 Accepted</code>{" "}
            with a non-empty body, or, since rules version {ASYNC_RESULT_RULES_ROW.version} (
            {ASYNC_RESULT_RULES_ROW.effectiveAtUtc.slice(0, 16).replace("T", " ")} UTC), settled and answered{" "}
            <code>202 Accepted</code> and vet402 later fetched the result without paying and confirmed it was
            delivered. Since rules version {ASYNC_RESULT_CONTENT_RULES_ROW.version} (
            {ASYNC_RESULT_CONTENT_RULES_ROW.effectiveAtUtc.slice(0, 16).replace("T", " ")} UTC) that result has to carry
            something other than status words (a result fetched before that version reached production is read under the
            earlier rules), and a result vet402 fetched itself whose final answer said the job failed
            or was cancelled can count as a failure on the seller&apos;s side under the same
            two-day rule as any other failure. {ASYNC_FINAL_FAILURE_CONDITION_TEXT}A <code>202</code> vet402 could not fetch, stopped fetching, or bought from an
            unlisted wallet is never counted against the seller),{" "}
            <strong>settle_failed</strong>, and the settlement-claim states. An L1 result is never
            reported as a pass or a fail, and an L0 pass is never a statement that the endpoint
            delivered. A temporary outage can produce the same record as a permanent one, which is
            why a fail is published only after consecutive failing probes and everything carries an
            &quot;as of&quot; timestamp. The full definitions are at{" "}
            <a className="doc-link" href="/observatory/methodology">
              /observatory/methodology
            </a>
            .
          </p>
          <p>
            &quot;Unverified&quot; is not a negative assessment. unverified means vet402 does not have grounds to publish either pass or fail yet. It is not a failure and is never counted as one: it is an entry not yet reached by the rolling schedule, an entry whose failing probe has not met the publication gate, an entry recorded as path_template, or the remainder after the three above. The remainder includes a latest reason of rate_limited, tls, request_shape, or unsafe_target. It also includes a latest reason of method_undeclared, for which no request was sent before 2026-09-02, and body_over_cap, for which a 402 came back and the body was not read to the end. A listing that declares no HTTP method, or a method other than GET, POST, HEAD, or DELETE, is measured with GET, and two consecutive failures of that probe can be published as fail.
          </p>
          <p>
            Results age. vet402 re-tests on a published cadence and updates results automatically, but
            between measurements the world can change faster than vet402 does. Always read a result
            together with its timestamp, and treat the live result page — not any copy,
            screenshot, or badge — as the only current statement.
          </p>
          <p>
            If you operate an endpoint and believe a result about it is wrong, the challenge route
            in section 8 applies to verification results exactly as it applies to scores: it is
            free, needs no account, and one person reads that inbox. A dispute filed through the
            signed route runs one fresh L0 probe of the endpoint immediately, recorded like any
            other probe under the same publication gate; it does not trigger a new purchase. vet402
            publishes corrections openly and records them in a corrections log. vet402 does not promise a
            minute at which a dispute filed on the record form is measured.{" "}
            {formDisputeQueueSentence(l0ProbeScheduleLabel())}
          </p>
          {/* 2026-09-29 監査 4 周目: L1（購入）の結果への異議の扱い。実装にあることだけを書く——
              異議は L0 を 1 回測り直すだけで購入はしない（src/lib/observatory/disputes.ts）。
              記録頁に「disputed」の印を付ける実装は無いので、付けるとは書かない。 */}
          <p id="l1-disputes" className="scroll-mt-24">
            <strong>Disputing a purchase (L1) result.</strong> If you think a purchase record is
            wrong — for example that vet402 paid and your endpoint did deliver, or that a failure was
            on vet402&apos;s side rather than yours — use the same routes. While vet402 looks at it, the record
            stays as it was recorded; vet402 does not delete or edit it because a dispute was filed. The
            record page does not currently carry a &quot;disputed&quot; marker while a dispute is
            open, and a dispute does not start a new purchase: the signed route re-runs the L0
            probe only. One person compares the record with the on-chain transfer and the response
            vet402 stored, and tells you what vet402 concluded. If vet402&apos;s measurement or its attribution was
            wrong, vet402 publishes a correction on{" "}
            <a className="doc-link" href="/corrections">
              /corrections
            </a>{" "}
            with the same weight as the record. A later purchase made under the normal schedule
            is added as a new record next to the old one, not in place of it.
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="sec-head">
            <span className="sec-no">14.</span>
            <span>Decisions you may not base on results</span>
          </h2>
          <p>
            Scores and verification results are informational. They exist to help a business
            decide how much friction to apply before accepting a payment or calling an endpoint.
            They are not built, tested, or represented as suitable for anything else, and some
            uses are expressly off the table:
          </p>
          <ul className="list-disc space-y-2 pl-5">
            <li>
              <strong>Investment decisions.</strong> Nothing vet402 publishes is investment advice, a
              research report, a solicitation, or a recommendation to buy, sell, or hold any
              token, security, or other asset, and nothing vet402 publishes says anything about the
              value or prospects of any project or business. Do not use scores or verification
              results to make, justify, or market an investment decision.
            </li>
            <li>
              <strong>
                Credit, insurance, employment, housing, and similar decisions about people.
              </strong>{" "}
              Scores and results describe addresses and endpoints, not people (section 6), and
              they must not be used as a factor in deciding whether a person gets a loan, a
              policy, a job, a home, or any similar benefit. They are not a consumer report and vet402
              is not a consumer reporting agency.
            </li>
            <li>
              <strong>Clipped or altered republication.</strong> If you quote a result, you must
              keep its &quot;as of&quot; timestamp and a link to the live result page, and you
              must not alter, truncate, or reframe it in a way that changes what it says —
              including presenting a past &quot;pass&quot; as current, or presenting a
              &quot;fail&quot; without the timestamp and re-test context the result page carries.
            </li>
          </ul>
          <p>
            Using the service for any of these is a breach of section 4 (acceptable use), and
            section 10 (your responsibility to vet402) applies to claims that arise from it. vet402 wrote
            this section because a snapshot that is accurate on the day it is taken becomes a
            false statement when someone strips the date off and waves it around; vet402 does not want
            its measurements doing that to anyone.
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="sec-head">
            <span className="sec-no">15.</span>
            <span>Badges</span>
          </h2>
          <p>
            vet402 may offer verification badges — small images or SVG embeds that show an
            endpoint&apos;s current verification status. If it does, this section is the license for
            them.
          </p>
          <p>
            <strong>What vet402 grants.</strong> If an endpoint you operate has a current verification
            result, vet402 grants you a limited, non-exclusive, non-transferable, non-sublicensable,
            revocable permission to display the badge for that endpoint on your own site and
            materials. The badge is vet402&apos;s; this is permission to display it, not a transfer of any
            right in it, and it does not license vet402&apos;s name or logo for any other use.
          </p>
          <p>
            <strong>Display conditions.</strong> A badge must be embedded so that it reflects the
            current result — use the live embed vet402 serves rather than a saved copy, because a
            screenshot of Tuesday&apos;s badge is a statement about Tuesday that starts lying the
            moment things change, and if you freeze it, the lie is yours: keeping a stale badge on
            display is the displayer&apos;s responsibility, not vet402&apos;s. The badge must link back to
            its live result page on vet402, must be reproduced without modification — no edits to
            its wording, marks, colors, or proportions, and no cropping the timestamp — and must
            not be displayed in a way that suggests vet402 endorses your business, audited anything
            beyond the tested endpoint, or guarantees future performance. &quot;Verified by
            vet402&quot; means exactly what section 13 says a result means, and a badge may not be
            used to imply more.
          </p>
          <p>
            <strong>Revocation.</strong> vet402 may withdraw permission for a badge at any time — in
            particular when the underlying result changes, goes stale, or is corrected, or when a
            badge is being displayed in breach of this section. The live embed updates or goes
            blank on its own. If you have displayed the badge any other way and vet402 asks you to
            remove it, you will do so within 5 business days. Continuing to display a badge after
            the permission behind it has ended is use of vet402&apos;s mark without a license, and section
            10 applies to claims that arise from a badge displayed in breach of this section.
          </p>
        </section>

        <section id="seller-plan-pro-usdc" className="scroll-mt-24 space-y-2">
          <h2 className="sec-head">Seller plan and Pro paid in USDC</h2>
          <p>
            Each payment buys one block of 30 days for one host or one Pro key. They do not renew by
            themselves. What each one includes, its price, payment, when each block starts and refunds are on
            the{" "}
            <a className="doc-link" href="/legal/notice#commercial-transactions">
              Legal Notice
            </a>
            . Buying a seller plan does not buy a verdict: the{" "}
            <a className="doc-link" href="/integrity#no-paid-results">
              Integrity Terms
            </a>{" "}
            apply to every host in the same way.
          </p>
        </section>

        <section className="space-y-2">
          <h2 id="paid-subscriptions" className="sec-head">
            <span className="sec-no">16.</span>
            <span>Paid subscriptions</span>
          </h2>
          <p>
            Paid plans raise the monthly lookup quota for API calls made with your key. A decision on one
            listing uses one lookup, and a batch check uses one lookup for each URL it accepts. The calls
            that use the quota are listed under &quot;When you need a key&quot; on the{" "}
            <a className="doc-link" href="/connect">
              Connect page
            </a>
            . Paid plans are for business use,
            and where consumer law applies, it prevails. They are billed after an API key exists, from
            the dashboard, in US dollars via Stripe. Public pages — the observatory and the payee lookup —
            stay free and do not require a key.
          </p>
          <p>
            <strong>What you buy.</strong> A month of the stated lookup quota for that plan, shared
            across every key on the account. The subscription renews automatically each month and is
            charged in advance at the start of each period until you cancel. The seller disclosure
            required by Japan&apos;s Act on Specified Commercial Transactions is on the{" "}
            <a className="doc-link" href="/legal/notice#commercial-transactions">
              Legal Notice
            </a>
            . Unused lookups do not roll over. Changing plan in the
            middle of a period is handled by Stripe; the next invoice may include a prorated
            difference. The current plan names and prices are the ones shown on Billing at the
            moment you pay, not a price quoted elsewhere.
          </p>
          <p>
            <strong>Tax.</strong> Prices on Billing are quoted in US dollars. The amount charged at
            checkout is the full price; Japan consumption tax is not added on top. vet402 is operated
            as a consumption-tax-exempt sole proprietorship in Japan and is not registered as a
            qualified invoice issuer under Japan&apos;s invoice system, so qualified invoices cannot be
            issued.
          </p>
          <p>
            <strong>Existing subscribers.</strong> If vet402 later changes the public price or monthly
            quota for a plan, new subscriptions at the new Stripe price use the new terms unless you
            agree otherwise. An existing paid subscription keeps the Stripe price and quota from the
            last renewal until vet402 sends email notice at least thirty days before a price or quota
            change on renewal, and at least twelve months have passed on that Stripe price.
          </p>
          <p>
            <strong>Cancel.</strong> Cancel from the Stripe customer portal linked on Billing
            (&quot;Manage subscription&quot;). Access to the paid quota continues until the end of
            the current period, then the account returns to Free. vet402 does not refund unused lookups
            or unused time on a cancelled period.
          </p>
          <p>
            <strong>Failed payment.</strong> If a renewal charge fails, Stripe retries. Until that
            finishes, Billing will say so and the current plan stays. If retries fail, the
            subscription ends and the account returns to Free. Card, invoices, and tax details are
            managed in the portal by Stripe, not by vet402. Billing itself sends you nothing from
            vet402. The service does send email in other places — record-change notifications you
            asked for, replies about a dispute, the forwarding of a record dispute sent from the form on a
            record page to vet402&apos;s support inbox, a message with a sample call when an API key is created or
            replaced, one reminder about an unused API key, and notices to a
            seller before vet402 publishes results that name it — which is why Resend is named as a subprocessor in{" "}
            <a className="doc-link" href="/legal/privacy">
              the privacy policy
            </a>
            .
          </p>
        </section>

        {/* 2026-12-09 オーナー承認: 有料の優先測り直しの約束と返金（priority-retest-intake.ts・docs/operations/priority-retest-open-uq.md）。 */}
        <section id="priority-re-measure" className="space-y-2 scroll-mt-24">
          <h2 className="sec-head">
            <span className="sec-no">17.</span>
            <span>Paid priority re-measure</span>
          </h2>
          <p>
            {PRIORITY_RETEST_PAUSED ? <><strong>Paused at the moment.</strong>{" "}</> : null}
            Anyone can pay {priorityRetestPriceLabel()} on Base over x402 to ask vet402 to measure one listing in its
            catalog sooner. Paying moves when vet402 measures. Paying does not buy a better verdict. The new purchase can
            move it either way. The free re-measure request
            at <a className="doc-link" href={PRIORITY_RETEST_FREE_PATH}>{PRIORITY_RETEST_FREE_PATH}</a> stays open. While
            the route answers <code>priority_retest_paused</code>, it takes no payment.
          </p>
          <p>
            <strong>What you buy.</strong> vet402 runs L0 on that listing, a free check of its 402 answer, on the first hourly
            run after the paid request. That L0 only decides whether vet402 buys. It is not recorded and does not change a
            verdict either way (the scheduled L0 runs still check the listing at their own times). A failed L0 is checked
            again on the next
            hourly run. After a passing L0, on the hourly runs for up to 24 hours after the paid request, vet402 tries to buy
            the listing once at L1 with its own wallet. vet402 does not promise that the purchase happens: the daily budget,
            the per-seller cap, the spending stop or a failed L0 can keep it from buying. Before it takes the payment, vet402
            checks the spending stop, the daily budget, the per-seller cap and whether its L1 run would pick the listing now,
            and refuses the request without charging when one of them already blocks the purchase or cannot be read.
          </p>
          <p>
            <strong>Done, and where to see it.</strong> A request is done only when vet402 records a paid L1 attempt made for
            that request. A purchase from the daily run, or any other purchase of the same listing, does not count. That
            purchase is part of the purchase record on the seller page for the listing&apos;s host, and{" "}
            <code>GET /api/v1/sellers/priority-retest?id=</code> with the id from the paid answer returns its purchase id
            (evidence_purchase_id) and the request&apos;s status.
          </p>
          <p>
            <strong>Refund.</strong> A paid request closes as expired when no paid L1 attempt made for it is recorded within
            24 hours, and as refused when the listing leaves the catalog after payment or vet402 could not record the payment or confirm that it settled (the request is then not measured, and the operator checks the payment on chain). For an expired or refused request,
            the operator of vet402 returns the same amount of USDC by hand to the wallet that paid, on Base, within 7 days of
            the paid request (refund_by in the status). A request that reaches done is not refunded, whatever that attempt showed.
          </p>
        </section>

        {prepaidConfigured() && (
          <section id="prepaid-lookups" className="space-y-2 scroll-mt-24">
            <h2 className="sec-head">
              <span className="sec-no">18.</span>
              <span>Prepaid lookup packs</span>
            </h2>
            <p>
              After the monthly quota on a keyed account is exhausted, vet402 may offer optional
              one-time prepaid packs from Billing. Each pack adds a fixed number of score and
              decision API lookups. Lookup quality and verdict rules are the same whether the call
              draws on the monthly quota or on prepaid credits.
            </p>
            <p>
              <strong>What you buy.</strong> A single charge per pack, in US dollars via Stripe
              Checkout ({(["pack5", "pack20"] as const)
                .map((id) => {
                  const pack = PREPAID_PACKS[id];
                  return `${prepaidPackPriceLabel(id)} for ${pack.credits.toLocaleString("en-US")} lookups`;
                })
                .join("; ")}
              ). Credits become available when Stripe reports payment succeeded. Each credit is one
              keyed lookup on the same routes that already count against the monthly quota.
            </p>
            <p>
              <strong>Expiry.</strong> Prepaid credits expire {PREPAID_PACKS.pack5.validityDays}{" "}
              days after purchase. Unused credits do not roll over and are not refunded or exchanged
              for cash, except where applicable law requires.
            </p>
            <p>
              <strong>Order of use.</strong> On the Free plan, free daily decision calls are used first, then
              the monthly quota. On the other plans, the monthly quota is used first. Prepaid credits are used last,
              after the free daily decision calls (Free plan) and the monthly quota are exhausted for that account.
              Expired packs are not used.
            </p>
          </section>
        )}
      </article>
    </main>
  );
}
