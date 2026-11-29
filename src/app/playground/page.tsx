import type { Metadata } from "next";
import Link from "next/link";
import { headers } from "next/headers";
import { pageMetadata, breadcrumbJsonLd } from "@/lib/seo";
import { safeJsonLd } from "@/lib/util/json-ld";
import PlaygroundClient from "./playground-client";

/**
 * /playground — 実購入検証のライブデモ（Phase 0.1・仕様書§4）。
 *
 * 初見の審査員が5分以内に「カタログ → ライブL0プローブ → 実購入レシート →
 * 下流バッジ」の一本道を体験できることが受け入れ条件。語彙は観測所と同じ
 * 閉集合（pass / fail / unverified）。スコアや評価語はここにも出さない —
 * L1 の実購入証拠（txハッシュ付き）へ実物のまま接続するのがデモの価値。
 *
 * 候補は「直近の L0 が pass のエンドポイント」に限定する: 初手で
 * 死んだ壁を踏ませると、デモの5分が製品でなく相手側の不調の説明で終わる。
 */

export const metadata: Metadata = pageMetadata({
  title: "Playground: watch a live verification",
  description:
    "Pick a listed x402 endpoint and watch vet402 probe its payment wall live: the 402 challenge, the catalog cross-check, and the purchase receipts behind it.",
  path: "/playground",
});

export const revalidate = 600;

export default async function PlaygroundPage() {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  const breadcrumb = breadcrumbJsonLd([
    { name: "Home", path: "/" },
    { name: "Playground", path: "/playground" },
  ]);

  return (
    <main className="px-4 pt-8 pb-4 sm:px-6 md:px-8 md:pt-12">
      <article className="sheet">
        <script
          type="application/ld+json"
          nonce={nonce}
          suppressHydrationWarning
          dangerouslySetInnerHTML={{ __html: safeJsonLd(breadcrumb) }}
        />

        <div className="page-meta">
          <div className="page-meta-col">
            <span>Live demonstration: one endpoint, one probe</span>
            <span>Candidates load when you open this page</span>
          </div>
          <div className="page-meta-col">
            <span>vet402</span>
            <span>
              <Link href="/observatory" className="underline">
                Observatory
              </Link>
              {" · "}
              <Link href="/observatory/methodology" className="underline">
                Methodology
              </Link>
            </span>
            <span>No account. No key. Facts only</span>
          </div>
        </div>

        <h1 className="page-title mt-8">Playground</h1>
        <div className="mt-8 flex flex-col gap-1 sm:flex-row sm:gap-0">
          <p className="shrink-0 text-brand-deep sm:w-[10ch]">Abstract</p>
          <p className="min-w-0 max-w-[62ch] text-brand">
            vet402 verifies x402 payment endpoints by <strong>actually using them</strong>: probing
            the payment wall (L0), and above that, paying the listed price with its own funds and
            recording whether the payment settles (L1). Every receipt is public, transaction hash
            included. This page lets you run the L0 step yourself, live, against a real listed
            endpoint, and then follow the same evidence trail a paying agent would read.{" "}
            <strong>pass / fail / unverified</strong> are defined measurements, not opinions (
            <Link href="/observatory/methodology" className="underline">
              definitions here
            </Link>
            ).
          </p>
        </div>

        <PlaygroundClient />

        <h2 className="sec-head">
          <span className="sec-no">4.</span>
          <span>What you just ran</span>
        </h2>
        <p className="doc-p">
          The probe uses the HTTP method the catalog entry declares when that method is GET, POST,
          HEAD, or DELETE, and GET when the entry declares no method or a method outside that set.
          It reads the wall&apos;s answer: did it return <code>402</code> with a parseable{" "}
          <code>accepts</code> array, and does that answer agree with what the catalog promised
          (price, asset, network, payee)? That is L0. No payment is attached. The challenge itself is
          the observable. It is the same measurement the{" "}
          <Link href="/observatory" className="underline">
            Observatory
          </Link>{" "}
          performs over the public catalog. On that Observatory measurement, two failures in a row
          on that probe can be published as fail. Demo probes are not written into the public
          register. The catalog itself is read in runs roughly two hours apart. The probes run
          on a rolling schedule rather than sweeping every endpoint every day. Coverage figures for
          the last 7 days load with the catalog when you press Run.
        </p>
        <p className="doc-p">
          L1 receipts on each endpoint&apos;s page are real purchases made under a hard daily
          budget, and failures are published with the same weight as successes (
          <Link href="/observatory/state" className="underline">
            State of x402
          </Link>
          ) carries the aggregate numbers.
        </p>
      </article>
    </main>
  );
}