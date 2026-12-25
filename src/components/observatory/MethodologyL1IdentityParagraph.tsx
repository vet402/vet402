import Link from "next/link";
import { methodLimitText } from "@/lib/decision/rules-text";
import { L0_CLIENT, L1_CLIENT } from "@/lib/evidence/publishable";
import { integrity13Active } from "@/lib/integrity/integrity-copy";
import TrackedLink from "@/components/site/TrackedLink";
import { methodologyL1IdentityHeading, SELLER_PLAN_FROM_UA_HREF } from "@/lib/observatory/methodology-l1-identity-copy";

const L0_RECHECK_CLIENT = "vet402-observatory-l0-recheck/1.0";
const METHODOLOGY_SUFFIX = "(+https://vet402.com/observatory/methodology)";

function UserAgentCodes() {
  return (
    <>
      <code>{L0_CLIENT}</code>, <code>{L0_RECHECK_CLIENT}</code> and <code>{L1_CLIENT}</code>, each with{" "}
      <code>{METHODOLOGY_SUFFIX}</code>
    </>
  );
}

/** 2026-12-08: for a seller who followed the User-Agent from their own logs. Text matches SELLER_PLAN_FROM_UA_SENTENCE. */
function SellerPlanFromUa() {
  return (
    <>
      {" "}
      If vet402 bought from your endpoint, you can ask for a free re-measure at{" "}
      <TrackedLink href={SELLER_PLAN_FROM_UA_HREF} event="seller_plan_click" props={{ target: "methodology_l1" }} className="underline">
        /sellers/plan
      </TrackedLink>
      , which also links to the seller search.
    </>
  );
}

function CovertCorrection() {
  return (
    <>
      {" "}
      Until 2026-09-05 this page said purchases were made &ldquo;covertly&rdquo; , that was never true of the
      implementation, and it is corrected on{" "}
      <Link href="/corrections" className="underline">
        /corrections
      </Link>
      .
    </>
  );
}

function LegacyBody() {
  return (
    <>
      Every request in this pipeline (the unpaid L0 probe, the unpaid read of the <code>402</code> challenge, and the
      paid request itself) carries a <code>User-Agent</code> that says who vet402 is and links back to this page:{" "}
      <UserAgentCodes />
      . There is no rotation, no disguise and no attempt to look like an ordinary buyer. A seller who wants to treat
      vet402 differently can, and can do so from the first byte of the request. A purchase that succeeds for vet402 does
      not stand in for another buyer. The same seller can return a different answer to a request that does not carry
      this User-Agent, and this row does not show what that buyer received.
      <SellerPlanFromUa />
      <CovertCorrection />
    </>
  );
}

function Integrity13Body({ at }: { at: Date }) {
  return (
    <>
      Most requests in this pipeline (the unpaid L0 probe, the unpaid read of the <code>402</code> challenge, and most
      paid requests) carry a <code>User-Agent</code> that says who vet402 is and links back to this page:{" "}
      <UserAgentCodes />
      . They are paid from wallets listed on{" "}
      <Link href="/wallets" className="underline">
        /wallets
      </Link>
      . A share of purchases, set by a published parameter, is made from wallets that are not listed while in use, so
      that a seller cannot recognise vet402 and answer it differently. Those purchases do not carry the vet402
      User-Agent while the wallet is in use. The User-Agent is published with the wallet when it retires. Each such
      purchase is recorded in the ledger on the day it is made, with a commitment to the payer and transaction, and is
      included in that day&apos;s anchored root. The payer and transaction themselves are published when the wallet is
      retired. Blind purchase rows join past-day rollups only after the wallet retires. {methodLimitText(at)}
      <SellerPlanFromUa />
      <CovertCorrection />
    </>
  );
}

export function MethodologyL1IdentityParagraph({ at = new Date() }: { at?: Date }) {
  const heading = methodologyL1IdentityHeading(at);
  return (
    <p className="doc-p">
      <strong>{heading}.</strong> {integrity13Active(at) ? <Integrity13Body at={at} /> : <LegacyBody />}
    </p>
  );
}