/**
 * SiteFooter — the page foot of the document.
 *
 * 2026-08-13 vet402: the three-part RFC page foot
 * (`vet402 · Independent Measurement · [Page 1]`) closes every page, under the
 * double rule that opens a memo's back matter. The index below it is set as an
 * RFC index, not as a marketing sitemap.
 *
 * Vouch is a stealth/pseudonymous Web3 product (mode B minimal disclosure,
 * see legal_requirements.md #4). Mode B withholds the operator's *personal*
 * identifiers (legal name, address, phone) — those stay disclosure-on-request.
 * It does not withhold the trade name: per brand.md (2026-07-31 Takeshi ruling,
 * which postdates legal_requirements.md), every product carries KIZUNA Creation
 * as the maker. Vouch has no locale switching — it is English throughout — so
 * it follows Banto's English-locale page, which renders the credit in ASCII
 * parens. Contact remains email-only. Paid plans are billed from the
 * dashboard; since 2026-09-29 /legal/notice carries the Specified Commercial
 * Transactions disclosure (personal identifiers on request, Art. 11 proviso).
 */

import Link from "next/link";
import OutboundAnchor from "@/components/site/OutboundAnchor";
import { Wordmark } from "@/components/site/Wordmark";
import { clarityExcludedPath } from "@/lib/clarity";

// 2026-09-02 Takeshi「フッターのバランスが悪い。本当に必要なものだけ残し、配置と内容を最適化」。
// それまでは Index 11 / Operator 6 / Cite 2 の 3 列で、左だけが長い索引だった。
// 3 列を「測定の記録 / 使う / 会社」に組み直して 5 / 4 / 4 に揃え、法務と機械向けは
// 1 行の小さな列に落とす（読者の次の一手ではないが、無いと約束を破る）。
// 落としたもの: Leaderboard と Measured accuracy（ヘッダの副ナビと LP §4 から到達できる。
// /accuracy は 2026-09-02 時点で 3 表とも 0 件で、奥付から誘導する先ではない）。
// 足したもの: Impact ledger と Decisions（監査で inbound が LP の 1 本だけと判明。
// 審査員が見る実購買の証拠ページが索引に無いのは、索引の役目を果たしていない）。
// 2026-11-09: Google は /x402/chains・/x402/check-a-seller・/x402/stablecoin-payments を
// 「Discovered - currently not indexed」と報告していた。フッターからの内部リンクが無かったため、
// x402 ガイド列を足す。
const COLUMNS: { caption: string; label: string; links: { label: string; href: string }[] }[] = [
  {
    caption: "x402",
    label: "x402 guides",
    links: [
      { label: "What is x402", href: "/x402" },
      { label: "Check a seller", href: "/#lp-paste-url" },
      { label: "Seller reputation API", href: "/x402/seller-reputation-api" },
      { label: "x402 trust score", href: "/x402/trust-score" },
      { label: "Agent payment safety", href: "/x402/agent-payment-safety" },
      { label: "x402 by chain", href: "/x402/chains" },
      { label: "Stablecoin payments", href: "/x402/stablecoin-payments" },
      { label: "What is ERC-8004", href: "/erc-8004" },
      { label: "Glossary", href: "/x402/glossary" },
    ],
  },
  {
    caption: "Measurements",
    label: "Measurement records",
    links: [
      { label: "Observatory", href: "/observatory" },
      { label: "State of x402", href: "/observatory/state" },
      { label: "Impact ledger", href: "/impact" },
      { label: "Decisions", href: "/decisions" },
      // 2026-08-13 UX監査R1 [C8]: 「Corrections are logged publicly」の約束の帳簿。
      { label: "Corrections", href: "/corrections" },
      // 2026-11-27 F9: vet402 が自分に課す決まりと失敗の帰属。
      { label: "Integrity Terms", href: "/integrity" },
    ],
  },
  {
    caption: "Use",
    label: "Use vet402",
    links: [
      { label: "Connect", href: "/connect" },
      { label: "API reference", href: "/docs/api" },
      { label: "Get an API key", href: "/signup" },
      { label: "Dashboard", href: "/dashboard" },
      { label: "Verify a payee", href: "/payee" },
      { label: "Sellers", href: "/sellers" },
    ],
  },
  {
    caption: "About",
    label: "About vet402",
    links: [
      { label: "About vet402", href: "/about" },
      { label: "FAQ", href: "/faq" },
      { label: "Blog", href: "/blog" },
      { label: "Status", href: "/status" },
      // 2026-08-14: 公開の運営者介入ログ（credible-neutrality の担保）。
      { label: "Operator log", href: "/operator-log" },
      // 2026-09-02: LP §5 末尾の「Follow the build」箱を段落へ畳んだぶん、外部の 2 本は
      // サイト全頁から辿れる奥付にも置く。
      { label: "X @vet402_com", href: "https://x.com/vet402_com" },
      { label: "GitHub", href: "https://github.com/vet402/vet402" },
    ],
  },
];

const PRIVACY_CHOICES_HREF = "/legal/privacy#privacy-choices";

// 法務と機械向け。約束として要るが、初見の読者の次の一手ではないので 1 行に落とす。
const SMALL_PRINT_LINKS = [
  { label: "Terms", href: "/legal/terms" },
  { label: "Privacy", href: "/legal/privacy" },
  { label: "Legal notice", href: "/legal/notice" },
  // 2026-09-29: 特商法の表示と独立性の開示（どちらも /legal/notice の節）。
  { label: "Commercial disclosure", href: "/legal/notice#commercial-transactions" },
  { label: "Relationships", href: "/legal/notice#relationships" },
  { label: "Contact", href: "/legal/notice#contact" },
  // 2026-10-31 Microsoft Clarity の同意を後から変える入口。凍結面以外では常に出す。
  { label: "Privacy choices", href: PRIVACY_CHOICES_HREF },
  { label: "RSS", href: "/blog/rss.xml" },
  { label: "llms.txt", href: "/llms.txt" },
];

export function SiteFooter({ pathname = "" }: { pathname?: string }) {
  const year = new Date().getFullYear();
  // 凍結面（/rwa・/tokyo・/ethonline）とトークンを URL に載せる頁は Clarity を動かさないので、
  // ID がある時も入口を出さない（凍結面は見た目を変えない。2026-10-31）。
  const smallPrint = clarityExcludedPath(pathname)
    ? SMALL_PRINT_LINKS.filter((item) => item.href !== PRIVACY_CHOICES_HREF)
    : SMALL_PRINT_LINKS;

  return (
    // ヘッダと同じ式で紙面の本文列に揃える（外は main と同じ余白、内は .sheet と
    // 同じ余白）。奥付が本文と同じ走り出しに乗る。
    <footer className="mt-16 bg-ground px-4 pb-12 sm:px-6 md:px-8">
      <div className="mx-auto w-full max-w-[var(--column)] px-[var(--sheet-pad)] pt-1 lg:max-w-[1200px]">
        <div className="rule-double" />

        {/* RFC page foot — three parts, left / centre / right. */}
        <div className="flex items-baseline justify-between gap-3 pt-3 text-[0.84375rem] text-brand-lift">
          <Wordmark className="text-[0.84375rem]" />
          <span className="hidden sm:inline">Independent Measurement</span>
          <span>[Page 1]</span>
        </div>

        {/* 4 列。640px 未満は 1 列に積む（2 列だと末尾が孤立して段が崩れる）。 */}
        <div className="mt-10 grid gap-8 sm:grid-cols-2 lg:grid-cols-4">
          {COLUMNS.map((col) => (
            <nav key={col.caption} aria-label={col.label}>
              <p className="doc-caption">{col.caption}</p>
              <ul className="mt-3 space-y-0 text-[0.84375rem] sm:mt-4 sm:space-y-1">
                {col.links.map((item) => (
                  <li key={item.href}>
                    {item.href.startsWith("http") ? (
                      <OutboundAnchor
                        href={item.href}
                        className="inline-flex min-h-8 items-center text-brand hover:text-brand-deep"
                      >
                        {item.label}
                      </OutboundAnchor>
                    ) : (
                      <Link href={item.href} className="inline-flex min-h-8 items-center text-brand hover:text-brand-deep">
                        {item.label}
                      </Link>
                    )}
                  </li>
                ))}
              </ul>
            </nav>
          ))}
        </div>

        <nav aria-label="Legal and machine-readable" className="mt-10 border-t border-hair pt-5">
          <ul className="flex flex-wrap gap-x-2 gap-y-1 text-[0.84375rem] text-brand-lift">
            {smallPrint.map((item, i) => (
              <li key={item.href} className="flex items-center gap-x-2">
                {i > 0 && <span aria-hidden="true">·</span>}
                <Link href={item.href} className="inline-flex min-h-8 items-center hover:text-brand-deep">
                  {item.label}
                </Link>
              </li>
            ))}
          </ul>
        </nav>

        {/* 免責は 1 文。2026-10-01 オーナー指示で運営者名（KIZUNA Creation）をフッタから外した（将来戻す可能性あり）。
            運営者の情報は /legal/notice に残る。 */}
        <p className="mt-5 max-w-[72ch] text-[0.84375rem] leading-relaxed text-brand-lift">
          © {year} vet402. Results are measurements for agent and service operators, not a guarantee,
          credit assessment, or legal certification.
        </p>
      </div>
    </footer>
  );
}
