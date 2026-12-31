import type { Metadata } from "next";
import Link from "next/link";
import CodeBlock from "@/components/docs/CodeBlock";
import DocsToc, { type TocItem } from "@/components/docs/DocsToc";
import { TableScroll } from "@/components/site/TableScroll";
import { WideColumn } from "@/components/site/WideColumn";
import { buildMonth } from "@/lib/build-month";
import {
  DOCS_RECEIPTS_DESCRIPTION,
  DOCS_RECEIPTS_TITLE,
  RECEIPT_DOES_NOT_PROVE,
  RECEIPT_FIELDS,
  RECEIPT_PROVES,
} from "@/lib/docs/receipts-page-text";
import { ANCHOR_SIGNERS } from "@/lib/commitments/anchor-signers";
import { COMMITMENTS_ANCHOR_SIGNER } from "@/lib/commitments/commitments-copy";
import { PURCHASE_RECEIPT_PREFIX, PURCHASE_RECEIPTS_FROM } from "@/lib/receipts/purchase-receipt";
import { pageMetadata } from "@/lib/seo";

export const metadata: Metadata = pageMetadata({
  title: DOCS_RECEIPTS_TITLE,
  description: DOCS_RECEIPTS_DESCRIPTION,
  path: "/docs/receipts",
  markdown: true,
  perRouteOgImage: true,
});

const TOC: TocItem[] = [
  { href: "#what", label: "What a receipt is" },
  { href: "#fields", label: "Fields" },
  { href: "#get", label: "Get receipts" },
  { href: "#verify", label: "Check a receipt" },
  { href: "#proof", label: "Check without trusting vet402" },
  { href: "#proves", label: "What it shows" },
  { href: "#keys", label: "Keys" },
];

const SAMPLE = `{
  "type": "purchase_receipt.v1",
  "receipt": {
    "type": "purchase_receipt.v1",
    "purchase_id": "0b8c2a52-6f5e-4c1a-9d2e-1f0a3b4c5d6e",
    "resource_key": "seller.example/api/quote",
    "method": "GET",
    "network": "eip155:8453",
    "asset": "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
    "scheme": null,
    "amount_quoted": "1000",
    "amount_paid": "1000",
    "pay_to": "0xcccc…",
    "terms_hash": "x402-terms.v1:…",
    "response_sha256": "…",
    "response_bytes": 42,
    "response_basis": "full_body",
    "content_type_match": true,
    "http_status": 200,
    "outcome": "settled",
    "delivery": "delivered",
    "attempted_at": "2026-12-01T12:00:00.000000Z",
    "rules_version": "…",
    "payer_ref": { "kind": "address", "value": "0xaaaa…" },
    "tx_ref": { "kind": "tx", "value": "0x1111…" },
    "issued_at": "2026-12-02T01:00:00.000Z",
    "supersedes": null
  },
  "receipt_sha256": "…",
  "signature": { "alg": "ed25519", "kid": "…", "value": "…" },
  "anchor": { "day": "2026-12-02", "line": "purchase-receipt:v1:…" }
}`;

const NODE_CHECK = `curl -sL https://vet402.com/.well-known/vet402-keys.json -o keys.json
curl -sL 'https://vet402.com/api/v1/receipts/<purchase_id>' | jq .current > receipt.json
curl -sL 'https://vet402.com/api/v1/observatory/anchors/day?day=<anchor.day>' -o day.txt
# rootHash and prevRoot of that day: GET https://vet402.com/api/v1/observatory/anchors
node scripts/verify-receipt.ts --receipt receipt.json --jwks keys.json \\
  --day-payload day.txt --prev-root <prevRoot or genesis> --root <rootHash>`;

export default function ReceiptsDocsPage() {
  const from = PURCHASE_RECEIPTS_FROM.slice(0, 10);
  return (
    <main className="px-4 pt-8 pb-4 sm:px-6 md:px-8 md:pt-12">
      <DocsToc items={TOC} />
      <WideColumn />
      <article className="sheet sheet-wide mt-6 space-y-10">
        <div>
          <div className="page-meta">
            <div className="page-meta-col">
              <span>purchase_receipt.v1</span>
              <span>Ed25519</span>
              <span>
                Auth: <span className="text-signal">none</span>
              </span>
            </div>
            <div className="page-meta-col">
              <span>vet402</span>
              <span>{buildMonth()}</span>
            </div>
          </div>
          <h1 className="page-title mt-8">{DOCS_RECEIPTS_TITLE}</h1>
          <p className="mt-3 max-w-[62ch] text-brand">{DOCS_RECEIPTS_DESCRIPTION}</p>
        </div>

        <section id="what" className="scroll-mt-32 space-y-3">
          <h2 className="sec-head">What a receipt is</h2>
          <p className="text-[0.8125rem] text-brand">
            vet402 buys from x402 sellers with its own wallets and records each attempt (the L1 ledger). From {from} on,
            each recorded purchase gets a purchase_receipt.v1. The receipt states the terms the seller offered, what vet402
            paid, a hash of what came back, and the outcome. vet402 signs it with the same Ed25519 key that signs its API
            responses.
          </p>
          <p className="text-[0.8125rem] text-brand">
            The signed bytes are the UTF-8 bytes of <code className="text-brand-deep">{PURCHASE_RECEIPT_PREFIX}</code>{" "}
            followed by JCS (RFC 8785) of the receipt object. receipt_sha256 is sha256 of the same bytes. The prefix keeps a
            receipt signature apart from a response signature, which signs JCS of an object and starts with an opening brace.
          </p>
          <p className="text-[0.8125rem] text-brand">
            In-flight attempts and settlements still waiting for the on-chain re-read get no receipt yet. When a row changes
            later (for example a settlement found on chain after the attempt), vet402 issues a new receipt for the new values.
            Its supersedes field names the receipt_sha256 of the earlier one. The receipt store refuses edits and deletes.
          </p>
          <p className="text-[0.8125rem] text-brand">
            A receipt issued on a UTC day is a line <code className="text-brand-deep">purchase-receipt:v1:&lt;receipt_sha256&gt;</code>{" "}
            at the end of that day&apos;s ledger payload, so the root of that day covers the receipts as well as the ledger rows.
            A receipt is a record of one purchase. The{" "}
            <Link href="/docs/api#endpoints" className="underline">
              verdict receipt
            </Link>{" "}
            on GET /api/v1/check covers a verdict instead, and the evidence pack at /api/v1/evidence/&#123;purchase_id&#125;
            bundles one purchase for a dispute.
          </p>
          <CodeBlock label="purchase_receipt.v1" code={SAMPLE} />
        </section>

        <section id="fields" className="scroll-mt-32 space-y-3">
          <h2 className="sec-head">Fields</h2>
          <TableScroll label="purchase_receipt.v1 fields">
            <table className="w-full text-left text-[0.8125rem]">
              <thead>
                <tr>
                  <th className="py-1 pr-3">Field</th>
                  <th className="py-1 pr-3">Part</th>
                  <th className="py-1">Meaning</th>
                </tr>
              </thead>
              <tbody>
                {RECEIPT_FIELDS.map((f) => (
                  <tr key={f.name} className="align-top">
                    <td className="py-1 pr-3">
                      <code className="text-brand-deep">{f.name}</code>
                    </td>
                    <td className="py-1 pr-3">{f.group}</td>
                    <td className="py-1">{f.text}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroll>
        </section>

        <section id="get" className="scroll-mt-32 space-y-3">
          <h2 className="sec-head">Get receipts</h2>
          <ul className="list-disc space-y-1 pl-5 text-[0.8125rem] text-brand">
            <li>
              <code className="text-brand-deep">GET /api/v1/receipts?url=&lt;https URL&gt;&amp;limit=20</code> returns the
              receipts for one listing, newest first (limit 1 to 100).
            </li>
            <li>
              <code className="text-brand-deep">GET /api/v1/receipts/&lt;purchase_id&gt;</code> returns current and history
              for one purchase.
            </li>
            <li>
              <code className="text-brand-deep">GET /data/receipts/YYYY-MM-DD.jsonl</code> returns the receipts issued that
              UTC day, one JSON object per line, in the order of the lines in that day&apos;s ledger payload. CC BY 4.0. Each
              line also carries the three checks below in short form.
            </li>
            <li>
              <code className="text-brand-deep">POST /api/v1/receipts/verify</code> with a receipt as served checks the
              signature, receipt_sha256 and terms_hash on the server.
            </li>
          </ul>
          <p className="text-[0.8125rem] text-brand">No API key is needed. Each route has a per-IP limit, listed in the API reference.</p>
        </section>

        <section id="verify" className="scroll-mt-32 space-y-3">
          <h2 className="sec-head">Check a receipt</h2>
          <ol className="list-decimal space-y-1 pl-5 text-[0.8125rem] text-brand">
            <li>
              Signature. Build the bytes {PURCHASE_RECEIPT_PREFIX} followed by JCS of receipt, and check signature.value
              (base64url Ed25519) with the key in vet402-keys.json whose kid is signature.kid. The sha256 of the same bytes is
              receipt_sha256.
            </li>
            <li>
              Terms. Compute sha256 of JCS of the object v (x402-terms.v1), resource_key, method, network, asset, scheme,
              amount (the value of amount_quoted) and pay_to. terms_hash is x402-terms.v1: followed by that hex.
            </li>
            <li>
              Day root. Download the payload of anchor.day from /api/v1/observatory/anchors/day and find the line
              purchase-receipt:v1:&lt;receipt_sha256&gt;. sha256 of prevRoot (or genesis), a newline, and the payload bytes is
              the rootHash of that day on /api/v1/observatory/anchors, and the next sealed day names it as prevRoot.
            </li>
          </ol>
          <p className="text-[0.8125rem] text-brand">
            The repository has an offline checker that needs node:crypto and node:fs and no npm package:{" "}
            <a href="https://github.com/vet402/vet402/blob/main/scripts/verify-receipt.ts" className="underline">
              scripts/verify-receipt.ts
            </a>
            . It prints one PASS or FAIL line per check and exits 1 when a check fails.
          </p>
          <CodeBlock label="Offline check" code={NODE_CHECK} />
          <p className="text-[0.8125rem] text-brand">
            These three checks read the key and the day root from vet402 itself. The next section checks the same receipt
            against values vet402 cannot change after the fact.
          </p>
        </section>

        <section id="proof" className="scroll-mt-32 space-y-3">
          <h2 className="sec-head">Check without trusting vet402</h2>
          <p className="text-[0.8125rem] text-brand">
            Receipts are vet402&apos;s own purchase records. Anyone who saved a receipt, such as the seller or a third
            party, can confirm that vet402 did not rewrite it later. From 2026-12-10 the day payload ends with one line merkle-root:v1:&lt;root&gt;, the Merkle root of that
            day&apos;s receipt_sha256 values. GET /api/v1/receipts/&#123;purchase_id&#125;/proof returns the path from one
            receipt to that root (add ?receipt_sha256= for an earlier receipt of the same purchase). The repository CLI{" "}
            <a href="https://github.com/vet402/vet402/blob/main/cli/verify-proof.ts" className="underline">
              cli/verify-proof.ts
            </a>{" "}
            (node:crypto as its one dependency) reads these values from vet402 and checks each one as follows.
          </p>
          <ol className="list-decimal space-y-1 pl-5 text-[0.8125rem] text-brand">
            <li>
              The receipt. vet402 serves it, and can issue a newer receipt for the same purchase (supersedes). Pass the copy
              you saved with --receipt-file or its receipt_sha256 with --receipt-sha256, and the CLI asks for the proof of
              that exact receipt and fails when vet402 serves anything else. Without a copy, the last line says the receipt
              is the one vet402 serves now and was not compared with a saved copy.
            </li>
            <li>
              The key. The signing public key is pinned in the CLI source and the key file vet402 serves is not used to
              check the signature. A receipt signed by a key that is not pinned fails, and so does a served key file with a
              different key under a pinned kid. A rotation adds the new key to the CLI source, where the change is public in
              the git history. --trust-key-file replaces the pinned keys with a key file you saved yourself.
            </li>
            <li>
              The day payload and its root. The CLI rebuilds receipt_sha256 from the receipt, folds the proof, rebuilds the
              tree from every purchase-receipt line of the day payload, requires one merkle-root line as the last line with
              that root, and computes the day root as sha256 of prevRoot (or genesis), a newline and the payload.
            </li>
            <li>
              Which transaction to read. vet402 names it (anchoredTx on /api/v1/observatory/anchors). The CLI reads it
              through a Base RPC (default https://mainnet.base.org, --rpc for your own node) and requires chain 8453, a
              successful transaction from the anchor address of that day to itself with value 0 ({COMMITMENTS_ANCHOR_SIGNER} from
              2026-12-30, {ANCHOR_SIGNERS[0]!.address} before, both pinned in the CLI), and calldata vet402-anchor:v1:&lt;day&gt;:&lt;root&gt; with the same day and the root it computed. A
              commitments fingerprint in the calldata must be in the list /api/v1/commitments publishes. For days from
              2026-12-07 the CLI also reads each transaction those addresses have sent, from the 2026-12-07 anchor (nonce 117)
              for the earlier one and nonce 0 for the later one (both pinned in the CLI) up to the current nonce, found on Base by nonce, and requires the one /anchors list it fetched
              to explain each of them: a successful anchor whose day and root match that day&apos;s row, a repeat of a listed
              day with the same root, or a failed transaction that carries anchor calldata (it records nothing). An anchor for
              a day after the list&apos;s last anchored day gives retry (exit 4) for up to four hours after its block time, and
              a mismatch after that. Anything else is a mismatch: an anchor whose root differs from the list&apos;s root for
              its day, an anchor for a day the list leaves unanchored before its last anchored day, or a transaction that is
              not an anchor. So if vet402 anchored a day a second time with another root, no list vet402 can serve passes this
              check for a day from 2026-12-07 on: whichever of the two anchors the list names, the other is left over. This
              rests on the RPC you use. vet402 uses these addresses for anchors alone, so any other transaction from them makes the
              check fail. The CLI asks /anchors with from=2026-12-07 so the list reaches the first day; a list that does not
              reach it gives error. A receipt the RPC does not return is an error too, not a failed transaction. Days before
              2026-12-07 are not checked this way. --nonce-check-from with an earlier day starts the check at that day&apos;s
              anchor as the list names it, or at nonce 117 if that is earlier; a later day keeps nonce 117.
            </li>
            <li>
              Before the anchor. vet402 usually anchors a day within an hour after sealing it (sealing is 10:30 UTC on the
              next day). While /anchors shows no anchoredTx for the day, the CLI still reads the anchor address from nonce 117
              on. If Base has an anchor of that day, the answer is a mismatch when its root differs from the day bytes you
              were served, or when /anchors already lists later anchored days; otherwise it is retry for up to four hours
              after the anchor&apos;s block time (the list may be cached), then a mismatch. Only when Base has no anchor of
              that day does the CLI print ok (not yet anchored on Base): the day root was then compared with vet402&apos;s own
              /anchors and not with Base, and the last line says so. --require-onchain turns that case into exit 2. When 48
              hours have passed since the day ended and there is still no anchor, the CLI fails.
            </li>
          </ol>
          <p className="text-[0.8125rem] text-brand">
            The last line is one of: ok (on-chain), ok (not yet anchored on Base), fail (not anchored on Base within 48h of
            the day&apos;s end), retry (exit 4), not_covered (exit 5), mismatch, or error (a value could not be read).
            not_covered means vet402 answered that the receipt&apos;s day is before 2026-12-10, the first day whose payload
            carries a merkle-root line, and has no ML-DSA-65 signature, so there is no proof for this CLI to check. It is not an error and not a failed check.
            For such a day, check the purchase-receipt line in the day payload with scripts/verify-receipt.ts. retry means Base already has an
            anchor that /anchors does not list yet, for a day after its newest anchored day or for the day you check. /anchors is cached for up to three hours, so this
            can appear for a few hours after each daily anchor. Run the CLI again later; four hours after that anchor&apos;s
            block time it is a mismatch instead. retry also appears right after a day is sealed (10:30 UTC the next day) while
            the cached /anchors does not have that day yet; four hours after the seal it is a mismatch. A proof for a day before
            2026-12-10 is a mismatch unless you pass --daily-key-file with the ML-DSA-65 public key you saved and that
            day&apos;s signature passes, and an anchor of a day before the starting
            anchor that was sent after it is a mismatch too, unless it repeats that day&apos;s earlier anchor with the same root
            (the second 2026-08-14 anchor is one). An ok line also says when the receipt was not
            compared with a saved copy, and when the anchor came more than 48 hours after the day ended, because a late anchor
            leaves time to rebuild a day before it is anchored. Days up to 2026-11-23 were anchored on 2026-11-24, when
            anchoring began.
          </p>
          <p className="text-[0.8125rem] text-brand">
            Where a copy comes from: save the receipt when you first read it, from GET /api/v1/receipts/&#123;purchase_id&#125;
            (current), GET /api/v1/receipts?url=, or the day file /data/receipts/YYYY-MM-DD.jsonl. vet402 is the buyer in
            these purchases, so no one receives a receipt with the purchase itself. The SDK does not save purchase receipts.
            Its receiptStore keeps the buyer&apos;s own safePay receipt, a different record.
          </p>
          <p className="text-[0.8125rem] text-brand">
            What the CLI does not check: the honesty of the RPC it is pointed at, and, for days before 2026-12-07, the
            transactions next to the anchor (on 2026-11-24 vet402 sent a second anchor of 2026-08-14 with the same root,
            between the anchors of 2026-11-22 and 2026-11-23). Each run prints these on a NOTE line.
          </p>
        </section>

        <section id="proves" className="scroll-mt-32 space-y-3">
          <h2 className="sec-head">What it shows, and what it does not</h2>
          <p className="text-[0.8125rem] text-brand">A receipt that passes the three checks shows:</p>
          <ul className="list-disc space-y-1 pl-5 text-[0.8125rem] text-brand">
            {RECEIPT_PROVES.map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ul>
          <p className="text-[0.8125rem] text-brand">It does not show:</p>
          <ul className="list-disc space-y-1 pl-5 text-[0.8125rem] text-brand">
            {RECEIPT_DOES_NOT_PROVE.map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ul>
          <p className="text-[0.8125rem] text-brand">vet402 measures. It does not insure purchases.</p>
        </section>

        <section id="keys" className="scroll-mt-32 space-y-3">
          <h2 className="sec-head">Keys</h2>
          <p className="text-[0.8125rem] text-brand">
            Public keys are at{" "}
            <a href="https://vet402.com/.well-known/vet402-keys.json" className="underline">
              /.well-known/vet402-keys.json
            </a>
            . When vet402 rotates the key, the retiring public key stays in that file for at least 30 days, so receipts
            signed before the rotation stay checkable. Each key lists valid_from and valid_until as UTC dates.
            valid_from is the first day included. valid_until is the first day left out. null means that bound is not
            published. A signature check uses the kid and does not apply these dates. Save a copy of the key file next
            to receipts you keep.
          </p>
        </section>
      </article>
    </main>
  );
}
