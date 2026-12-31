import { operatorPublicNameJa } from "@/lib/operator";
import type { Metadata } from "next";
import { isRecordsUnread, readRecord } from "@/lib/public/records-read";
import { PublicRecordsFailedPage } from "@/components/site/PublicRecordsFailedPage";
import Link from "next/link";
import CodeBlock from "@/components/docs/CodeBlock";
import { WALLET_SETUP_COMMAND } from "@/lib/docs/wallet-page-text";
import { homeLedgerOf } from "@/components/site/HomeLedger";
import { getObservatoryStatsCached } from "@/lib/observatory/cached-reads";
import { fmt } from "@/lib/observatory/home-example";
import { pageMetadata } from "@/lib/seo";
import { SUPPORT_EMAIL, SUPPORT_MAILTO } from "@/lib/support";
import { SITE_URL } from "@/lib/site-url";

export const metadata: Metadata = pageMetadata({
  title: "vet402：AI エージェントの API 購入をこれ1つで",
  description:
    "用途と予算を渡すと、エージェントが API を探して確かめ、自分の財布から買い、支払いを確かめられます。判定の元は、vet402 が自社の資金で買った記録です。",
  path: "/ja",
  languages: {
    en: SITE_URL,
    ja: `${SITE_URL}/ja`,
    "x-default": SITE_URL,
  },
});

export default async function JaPage() {
  const statsRead = await readRecord(() => getObservatoryStatsCached());
  if (isRecordsUnread(statsRead)) {
    return <PublicRecordsFailedPage title="vet402 とは" />;
  }
  const stats = statsRead;
  const ledger = homeLedgerOf(stats);
  const readAt = stats?.readAt ?? null;
  const inconclusiveSettled = stats?.l1.inconclusiveSettled ?? 0;
  // 2026-12-08.1: 引き算ではなく l1.settledNotDelivered（202・HTTP なしの結果未確認を外した数）。
  const notDelivered = ledger && stats ? stats.l1.settledNotDelivered : null;

  return (
    <main className="px-4 py-12 sm:px-6 md:px-8">
      <article className="mx-auto max-w-xl space-y-8 text-[0.9375rem] leading-relaxed text-brand" lang="ja">
        <header className="space-y-3">
          <p className="text-[0.8125rem] text-brand-lift">
            <Link href="/" hrefLang="en" className="doc-link">
              English
            </Link>
          </p>
          <h1 className="page-title text-brand-deep">vet402 とは</h1>
          <p>
            AI エージェントの API 購入を、これ1つでまかなえます。用途と予算を渡すと、API を探して確かめ、自分の財布から買い、支払いを確かめられます。
          </p>
          <p>
            先に買うのは vet402 です。x402 決済の API を自社の資金で買い、届いたかどうかを公開台帳に記録しています。支払う前に見る ALLOW・WARN・BLOCK は、この記録と支払い条件から出します。
          </p>
          <p>
            買う手順は{" "}
            <Link href="/#lp-connect" className="doc-link">
              接続の手順（英語）
            </Link>
            にあります。
          </p>
          <p>ここに載る数値は測定結果であり、支払いや配達を保証するものではありません。</p>
        </header>

        {ledger && readAt && (
          <section aria-labelledby="ja-counts">
            <h2 id="ja-counts" className="font-[family-name:var(--font-display)] text-[1.25rem] font-semibold text-brand-deep">
              公開台帳（4 項目）
            </h2>
            <dl className="mt-4 grid grid-cols-2 gap-4 border-t border-hair pt-4">
              <div>
                <dt className="text-brand-lift">決済（settled）</dt>
                <dd className="tabular-nums text-brand-deep">{fmt(ledger.settled)}</dd>
              </div>
              <div>
                <dt className="text-brand-lift">配達（delivered）</dt>
                <dd className="tabular-nums text-brand-deep">{fmt(ledger.delivered)}</dd>
              </div>
              <div>
                <dt className="text-brand-lift">未配達（決済後に届かなかった分）</dt>
                <dd className="tabular-nums text-brand-deep">{notDelivered === null ? "読み取れません" : fmt(notDelivered)}</dd>
              </div>
              <div>
                <dt className="text-brand-lift">結果を見届けていない分（202・応答なし。売り手の未配達に数えない）</dt>
                <dd className="tabular-nums text-brand-deep">{stats ? fmt(stats.l1.settledResultUnseen) : "読み取れません"}</dd>
              </div>
              <div>
                <dt className="text-brand-lift">判定保留（4xx）</dt>
                <dd className="tabular-nums text-brand-deep">{fmt(inconclusiveSettled)}</dd>
              </div>
            </dl>
            <p className="mt-3 text-[0.8125rem] text-brand-lift">
              取得時刻（UTC）: <time dateTime={readAt}>{readAt.replace(/\.\d{3}Z$/, "Z")}</time>。{" "}
              {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- JSON API, not a page (link-api-prefetch test) */}
              <a href="/api/v1/observatory/state" className="doc-link">
                state API
              </a>{" "}
              と同じ集計です。
            </p>
          </section>
        )}

        <section aria-labelledby="ja-start">
          <h2 id="ja-start" className="font-[family-name:var(--font-display)] text-[1.25rem] font-semibold text-brand-deep">
            使い始める
          </h2>
          <p className="mt-2">
            AI アプリに買い物まで任せるなら、ターミナルでこの1行を打ちます。計画が出たら y と Enter を押します。手元に小さな財布ができ、上限は1回 $0.50・24時間 $2 です。上限が効くのは vet402 の支払いの道具だけなので、財布には少しだけ入れてください。Claude Code、Codex、Cursor、Claude Desktop につながります。macOS か Linux と、Node 20 以上が要ります。「Wallet ready.」と出たら、お金を入れる前に復元の言葉を紙に控えます。次に Base の USDC を1ドル分だけ入れ、AI アプリを再起動します。控え方とやめ方は{" "}
            <Link href="/docs/wallet" className="doc-link">
              財布の手順（英語）
            </Link>
            にあります。
          </p>
          <CodeBlock label="財布を作る1行" code={WALLET_SETUP_COMMAND} className="mt-3" />
          <p className="mt-4">
            確かめるだけなら、鍵は要りません。売り手の URL を{" "}
            {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- JSON API, not a page (link-api-prefetch test) */}
            <a href="/api/v1/check?url=https://seller.example/api" className="doc-link">
              GET /api/v1/check
            </a>{" "}
            に渡すと、ALLOW・WARN・BLOCK と、vet402 自身の購入記録が返ります。
          </p>
          <p className="mt-2">
            <code>npm install vet402</code> の <code>check()</code> は recommendation、reasonCodes、verifiedTerms、resourceId、evidenceUrl、retrievedAt、scoredAt を返します。delivery と evidence_age は返しません。同じ記録を HTTP か MCP で読んでください。
          </p>
          <p className="mt-2">
            MCP は <code>https://vet402.com/mcp</code> です。鍵は要りません。tools/list の順は find_x402_sellers、check_x402_seller、check_after_payment、gateway_pay_plan、check_my_x402_endpoint、check_payment_proof、check_8004_agent、check_nearai_attestation、check_concordium_agent、get_purchase_receipts、safe_pay_plan、request_payment_approval、get_payment_approval、check_github_repo です。request_payment_approval と get_payment_approval は、人に支払いの承認を頼む道具で、読むだけではありません。
          </p>
          <p className="mt-2">
            API キーが要るのは、キーを付けた decision や webhook の作成、watchlist への追加など、月次の keyed calls です。売り手の check 自体は鍵なしです。支払ったあとの照合は{" "}
            <Link href="/docs/after-payment" className="doc-link">
              支払い後の確認
            </Link>
            です。vet402 はその支払いを返金しません。
          </p>
          <p className="mt-2">ここに書いてある手順は測定の読み方です。次の支払いが届くことを保証しません。</p>
        </section>

        <section aria-labelledby="ja-operator">
          <h2 id="ja-operator" className="font-[family-name:var(--font-display)] text-[1.25rem] font-semibold text-brand-deep">
            運営
          </h2>
          <p className="mt-2">運営者: {operatorPublicNameJa()}</p>
          <p className="mt-1">
            連絡先:{" "}
            <a href={SUPPORT_MAILTO} className="doc-link">
              {SUPPORT_EMAIL}
            </a>
          </p>
        </section>
      </article>
    </main>
  );
}