/**
 * Named users of vet402: the data behind /integrations.
 *
 * 2026-12-07: グラント申請から URL で指せる「vet402 を使った名前のある人・組織」の一覧。
 * 載せる基準（変えるときは頁の先頭の文も変える）:
 * - 本人のアカウントの公開の発言（GitHub の issue・PR・コメント・コード）か、
 *   本人のサイトや README に置かれた vet402 のバッジだけ。
 * - 私信（メール）からは何も載せない。vet402 自身の利用・鍵なし呼び出し数・npm 数は載せない。
 * - quote は原文のまま（途中から切り出すのは可、語を足さない・変えない）、15 語以内。
 *   バッジの行は、本人が置いたバッジの alt 文をそのまま引く。
 * - use は vet402 側の 1 文。本人が書いていないことを足さない。
 * 各 URL と引用は 2026-12-07 に gh api / curl -sL で取り直して確かめた。
 */

export type NamedUserKind = "integration" | "badge" | "own-service";

export type NamedUser = {
  /** 表示名（製品・サービス名） */
  name: string;
  /** 本人のアカウント（GitHub ハンドル）またはサイトのドメイン */
  account: string;
  /** account が GitHub ハンドルなら true（頁で github.com/<account> にリンクする） */
  githubAccount: boolean;
  kind: NamedUserKind;
  /** 何に使ったか（vet402 側の 1 文） */
  use: string;
  /** 本人の発言・バッジへのリンク */
  url: string;
  /** 引用（原文のまま、15 語以内） */
  quote: string;
  /** 発言の日付（UTC, YYYY-MM-DD）。バッジは確かめた日。 */
  date: string;
};

export const NAMED_USERS_READ_ON = "2026-12-07";

export const NAMED_USER_SECTIONS: { kind: NamedUserKind; title: string; lead: string }[] = [
  {
    kind: "integration",
    title: "Built into a product",
    lead: "Products that read vet402 records and show them to their own users.",
  },
  {
    kind: "badge",
    title: "Badge on the operator's own site",
    lead: "Operators who placed a vet402 badge on their own site or README. The quote is the badge's alt text as published.",
  },
  {
    kind: "own-service",
    title: "Acted on a vet402 result about their own service",
    lead: "Operators who read a vet402 check or record of their own service and said in public what they did with it.",
  },
];

export const NAMED_USERS: NamedUser[] = [
  {
    name: "HISTOR",
    account: "alexar76",
    githubAccount: true,
    kind: "integration",
    use: "Links a changed MCP tool that has a known paid counterpart to the vet402 record for that URL and method.",
    url: "https://github.com/alexar76/histor/issues/14#issuecomment-7444663067",
    quote: "This was useful, and the first integration is live.",
    date: "2026-12-05",
  },
  {
    name: "Blue Agent",
    account: "madebyshun",
    githubAccount: true,
    kind: "integration",
    use: "Shows the vet402 delivery record for each seller domain in the Agent Exchange, merged on 2026-11-12.",
    url: "https://github.com/madebyshun/blue-agent/pull/550",
    quote: "Adds vet402's per-domain delivery record to the Agent Exchange",
    date: "2026-11-12",
  },
  {
    name: "Agent402.tools",
    account: "MikeyPetrillo",
    githubAccount: true,
    kind: "badge",
    use: "Shows the vet402 seller record badge for agent402.tools in the project README.",
    url: "https://github.com/MikeyPetrillo/Agent402/blob/a621043c47a0e8ed427ace1f7666a65bb74cd8d7/README.md#L238",
    quote: "vet402 record for agent402.tools",
    date: "2026-12-07",
  },
  {
    name: "Vextorium",
    account: "vextorium.com",
    githubAccount: false,
    kind: "badge",
    use: "Shows the vet402 seller record badge for api.vextorium.com on its home page.",
    url: "https://vextorium.com",
    quote: "vet402 record for api.vextorium.com: independent paid calls answered, last 30 days",
    date: "2026-12-07",
  },
  {
    name: "ClawFetch",
    account: "mssteuer",
    githubAccount: true,
    kind: "badge",
    use: "Shows the vet402 verified payee badge on its home page, for a payout wallet whose ownership it signed on vet402.",
    url: "https://clawfetch.ai",
    quote: "vet402 verified payee badge for ClawFetch",
    date: "2026-12-07",
  },
  {
    name: "SiteCheck",
    account: "bck-stack",
    githubAccount: true,
    kind: "own-service",
    use: "Matched the vet402 observatory export against its own ledger and added measured response times to slow tools.",
    url: "https://github.com/vet402/vet402/issues/86#issuecomment-6972448382",
    quote: "Slow tools now state their measured time in the description",
    date: "2026-11-18",
  },
  {
    name: "Solana Pulse gateway",
    account: "Timothymycompc",
    githubAccount: true,
    kind: "own-service",
    use: "Made monitors get a 402 on an empty body after the vet402 observatory marked two tools no_402 on 2026-11-22.",
    url: "https://github.com/Timothymycompc/solana-pulse-ai-agent-gateway/blob/172f596017164f89b36faf6a562fc16a20b9ac07/tests/monitor-probes.test.ts#L1-L2",
    quote: "Monitors and x402 directories must see 402 on an empty body",
    date: "2026-11-22",
  },
  {
    name: "Elara Mesh",
    account: "navigatorbuilds",
    githubAccount: true,
    kind: "own-service",
    use: "Replaced a README sentence about who had paid with a dated one that names the vet402 purchases.",
    url: "https://github.com/navigatorbuilds/elara-mesh/issues/1#issuecomment-6100745021",
    quote: "The README sentence is replaced with a dated one that names vet402",
    date: "2026-10-10",
  },
  {
    name: "WhaleTape",
    account: "Elipacosta88",
    githubAccount: true,
    kind: "own-service",
    use: "Updated the /coverage example in its 402 after vet402 purchases showed the example had drifted from the live answer.",
    url: "https://github.com/Elipacosta88/whaletape-x402-gateway/issues/1#issuecomment-6109731352",
    quote: "The /coverage example now shows 355 symbols and all six classes including rates",
    date: "2026-10-11",
  },
  {
    name: "Xynaptic",
    account: "ericchengech",
    githubAccount: true,
    kind: "own-service",
    use: "Stopped settling payments for calls that answer 503, after vet402 reported six paid calls that came back as 503.",
    url: "https://github.com/ericchengech/xynaptic-catalog/issues/1#issuecomment-6363324688",
    quote: "the pre-settlement availability check has been live in production since Oct 17",
    date: "2026-10-23",
  },
  {
    name: "Verity Layer",
    account: "meloliva14",
    githubAccount: true,
    kind: "own-service",
    use: "Ran the vet402 diagnose check on its own endpoint and reported a false BLOCK, fixed in vet402 PR #381.",
    url: "https://github.com/vet402/vet402/issues/101",
    quote: "Thanks for vet402 and the free diagnose.",
    date: "2026-11-17",
  },
  {
    name: "ozdreamtools",
    account: "ozdreamwalk",
    githubAccount: true,
    kind: "own-service",
    use: "Checked the vet402 record of its routes against its own request log and reported a miscount, changed on 2026-10-24.",
    url: "https://github.com/vet402/vet402/issues/43#issuecomment-6382148055",
    quote: "Thank you, and thanks for the quick change.",
    date: "2026-10-24",
  },
];

/** 頁の地の文（vet402 側の文）。テストが禁止の文体を見る。 */
export const NAMED_USERS_COPY = {
  title: "Who uses vet402",
  description:
    "Named people and teams who built vet402 into a product, show a vet402 badge, or acted on a vet402 result, each with a link to their own public words.",
  criteria:
    "An entry is listed only when the person said it in public from their own account, or placed a vet402 badge on their own site or README. Each row links to that statement.",
  removal: "To be taken off this page, open an issue at github.com/vet402/vet402.",
  removalUrl: "https://github.com/vet402/vet402/issues/new",
} as const;
