// ============================================================
// 鍵なしの公開 API の呼び出し件数（2026-10-07 に Hermes だけで開始・2026-10-11 に鍵なしの全部へ）。
//
// 鍵なしの /api/v1/resolve と /api/v1/resources/{id}/decision は api_usage に残らず、Vercel のログにも
// User-Agent が出ないので、何回呼ばれたかを数える場所が無かった。10-07 は User-Agent が `vet402-hermes/` の
// 呼び出しだけを数えた。10-11 から、鍵なしの呼び出しを全部、少数の決まった名前（client）に寄せて数える。
//
// client の値（clientUsageLabel。上から順に当てる）:
//   vet402-hermes/<版>・vet402-sdk/<版>・vet402-mcp/<版>
//                      … 配布物（利用者の手元で動く）。DISTRIBUTED_CLIENTS にある名前だけ。版は数字 3 組の semver、
//                         それ以外は `<名前>/other`
//   self-monitor       … 自社のカナリアと監視。UA の先頭の名前が SELF_MONITOR_NAMES にあるもの
//                         （scripts/surface-consistency-canary.ts の `vet402-surface-consistency-canary` など）か、
//                         `kizuna-` で始まるもの。利用の数字から除くために分ける。表に無い `vet402-<何か>` は
//                         自社のものとは限らない（第三者が vet402 を使う道具にそう名付け得る）ので other
//   crawler            … UA に bot / crawl / spider / slurp を含む
//   site               … ブラウザの UA（`Mozilla/` で始まる）で、vet402.com 自身の頁が呼んだもの
//                         （`Sec-Fetch-Site: same-origin`、または Referer が自サイト。売り手頁は判定を自動で引く）
//   browser            … それ以外のブラウザの UA
//   other              … 上のどれでもない（UA 無し・curl・node・python など）。@vet402/sdk と @vet402/mcp-server の
//                         今の版は vet402 の API への要求だけ vet402-sdk/ か vet402-mcp/ を名乗る。名乗らない版や
//                         ブラウザ、curl、node の既定はここ。SKILL.md をそのまま curl した人もここ。
//                         skill-live の計器だけは `vet402-skill-live` を名乗り、self-monitor に入る
// 保存するのは client_usage_daily の (UTC 日, client, ルート名, 件数) だけで、IP・URL・クエリ・鍵・resource_id・
// UA の生の文字列・Referer は保存しない（2026-12-07 から browser だけ、呼んだ頁のホスト名を client_referer_daily に数える）。ヘッダは名前を選ぶためだけに読む。
// 2026-11-26: network が分かる呼び出しだけ client_usage_daily_network に (UTC 日, client, ルート, network, 件数) を足す。
// 名前はどれも呼び手の自己申告（UA は偽れる）。数は「誰が」ではなく「どの入口が何回」を読む。
//
// 数えるのは鍵なしの呼び出しだけ（Authorization ヘッダが空。ルートの側で確かめてから呼ぶ）。decision の鍵つきは
// api_usage が鍵ごとに数えている。resolve は Authorization を読まない（いつも IP 枠）が、SDK と MCP サーバは鍵が
// 設定されていれば resolve にも Authorization を付けるので、付いている呼び出しは「鍵なし」の数に入れない。
//
// 応答を遅らせない: 書き込みは応答の後（runAfterResponse = next/server の after()）。
// 失敗しても応答は変わらない: 例外はログへ出して捨てる。
// 数えるのは、レート枠を消費したまま成功の応答（200）を返す呼び出しだけ。枠で断った 429/503 も、検証で落ちた
// 400 も、404/503 も数えない（resolve の 400/503 は枠を消費するが数えない。decision の 400/404/503 は枠を戻す）。
// 書き込みは枠の内側に収まる（UA を名乗るだけで書き込みを無制限に増やせない）。どちらのルートも 200 を返す直前で呼ぶ。
// 版は semver だけを残し、1 日の版つきの client の種類は MAX_CLIENTS_PER_DAY で止める（決まった名前と
// `<名前>/other` は呼び手が増やせないので、その数に入れない）。
// resolve は CDN が 60 秒キャッシュする（public-route.ts）ので、キャッシュから返った呼び出しは関数に届かず
// 数えられない。件数は「少なくともこれだけ」の下限として読む。
// ============================================================
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { runAfterResponse } from "@/lib/util/after-response";
import { logAndSwallowSafe } from "@/lib/util/log-safe";
import { OWN_ORIGINS } from "@/lib/decision/lookup-caller";
import { pageHost, upsertClientReferer } from "@/lib/api/client-referer";

/**
 * 2026-10-28: MCP の入口（/mcp）の 4 本を足した。列は text なので migration は要らない。
 * initialize は clientInfo から、tools/call は UA から client を決める（mcpClientUsageLabel）。
 */
export const MCP_USAGE_ROUTES = [
  "mcp:initialize",
  "mcp:check_x402_seller",
  "mcp:check_my_x402_endpoint",
  "mcp:find_x402_sellers",
  "mcp:safe_pay_plan",
  // 2026-12-23: 旗 GATEWAY_PAY_PLAN_ENABLED が "true" の間だけ数える（mcp/route.ts・keyless-daily/limit-route.ts）
  "mcp:gateway_pay_plan",
] as const;

export const DISCOVERY_USAGE_ROUTES = [
  "discovery:agent-card",
  "discovery:agent-json",
  "discovery:llms-txt",
  "discovery:llms-full-txt",
  "discovery:well-known-x402",
] as const;
/** 2026-12-28: https://vet402.com/https://… の文字の答え（src/app/check/text/route.ts）。中身は rest:check と同じで、入口だけ分けて数える。 */
export const URL_PREFIX_USAGE_ROUTE = "rest:url-prefix" as const;
export type McpUsageRoute = (typeof MCP_USAGE_ROUTES)[number];
export type ClientUsageRoute =
  | "resolve"
  | "decision"
  | "rest:check"
  | "rest:decision"
  | "rest:presign"
  | "rest:find"
  | typeof URL_PREFIX_USAGE_ROUTE
  | "rest:price_reference"
  | "paid:find"
  | typeof SAFEPAY_USAGE_ROUTE
  | McpUsageRoute
  | typeof MCP_OTHER_TOOL_LIMIT_ROUTE
  | KeyedRestUsageRoute
  | (typeof DISCOVERY_USAGE_ROUTES)[number];

/**
 * 2026-12-14: 鍵がないと通らない REST の口（guard.ts の authenticateApiRequest を通る口）。鍵つきの日次
 * （client_usage_keyed_daily・client-usage-keyed.ts の withKeyedUsage）だけに書く。鍵なしの表には出てこない。
 * 決まった語なので呼び手は増やせない（route の種類はこの一覧で止まる）。列は text なので migration は要らない。
 */
export const KEYED_REST_USAGE_ROUTES = [
  "rest:agent-history",
  "rest:agent-score",
  "rest:check-batch",
  "rest:decision-log-payment",
  "rest:event-outcome",
  "rest:graph-payto",
  "rest:guarantee-quote",
  "rest:observatory-watch",
  "rest:payee-history-flags",
  "rest:payee-score",
  "rest:payee-verdict-fast",
  "rest:payments-x402",
  "rest:scores-batch",
  "rest:wallet-score",
  "rest:watchlist",
  "rest:watchlist-item",
  "rest:watchlist-sellers",
  "rest:webhooks",
  "rest:webhook-item",
] as const;
export type KeyedRestUsageRoute = (typeof KEYED_REST_USAGE_ROUTES)[number];

/**
 * 2026-12-14: MCP の道具が日の上限に当たった行の route。数える道具（MCP_USAGE_ROUTES）はその名前で、それ以外の道具は
 * この 1 つに寄せる（道具の名前は呼び手が選べるので、そのまま route にしない）。keyless_daily_limit の行だけに使う。
 */
export const MCP_OTHER_TOOL_LIMIT_ROUTE = "mcp:other_tool" as const;

/**
 * 2026-12-06（SAFE_PAY A6）: @vet402/sdk の safePay が呼んだ鍵なしの REST の呼び出し。どのルート（resolve・decision・
 * check・presign）を呼んでも、route をこの名前で数える（safePay の呼び出しの数を pay() など他の SDK の呼び出しと分ける）。
 * 当てるのは UA が `vet402-sdk/<版>` で始まり、その後ろに空白で区切った `safePay` の語があるときだけ（usageRouteFor）。
 * client は今までどおり `vet402-sdk/<版>`。列は text なので migration は要らない。
 */
export const SAFEPAY_USAGE_ROUTE = "rest:safepay" as const;

/**
 * 配布物（利用者の手元で動き、vet402 の API を呼ぶときにこの名前を UA に名乗るもの）。
 * - `vet402-hermes`: Hermes プラグイン（github.com/kzmttkc/vet402-hermes・`vet402-hermes/0.1.0`）。今も名乗っている
 * - `vet402-sdk`・`vet402-mcp`: @vet402/sdk と @vet402/mcp-server。vet402 の API への要求に vet402-sdk/ か
 *   vet402-mcp/ を付ける（売り手への要求には付けない）。名乗らない版は other のまま
 * 新しい配布物に UA を付けるときは、出す前にここへ名前を足す（足さないと other に入る）。
 */
export const DISTRIBUTED_CLIENTS = [
  "vet402-hermes",
  "vet402-sdk",
  "vet402-mcp",
  // 2026-12-02: vet402 がほかのプロジェクトのために書いた道具（鍵なしの check を呼ぶ）。
  // 版が 2 組の roma-mcp-x402-check/0.1 は <名前>/other に入る。
  "innovation-lab-vet402-check",
  "olas-mech-vet402-check",
  "roma-mcp-x402-check",
  "near-x402-pay-vet402-check",
  "game-vet402-check",
  "elizaos-plugin-vet402-check",
  // 2026-12-27: vet402 が公開する AI 製品用のプラグイン。公開していない物の名前は足さない（プライバシーの頁に同じ一覧が出る）。
  "vet402-codex",
  "vet402-n8n",
  "vet402-opencode",
  "vet402-openclaw",
  "vet402-solana-agent-kit",
  "vet402-crewai",
  "vet402-copilot",
  "vet402-cline",
  "vet402-goat",
  // 2027-01-01: 公開した道具の User-Agent と同じ名前。
  "vet402-agents",
  "vet402-openhands",
  "vet402-qwen-code",
] as const;
/**
 * 自社の道具が名乗る UA の先頭の名前（`/`・空白・`(`・`;` の前まで）。完全一致だけ。
 * vet402 リポ: scripts/ のカナリア 2 本と、アプリが外へ出すときの名前（L0・L1 の測定、カタログ、照合、/rwa の頁、未掲載 URL の診断）。
 * Takeshi_Automation の scripts/: `vet402-<名前>/<版>` の 4 本。`kizuna-<名前>/<版>` は SELF_MONITOR_PREFIX で受ける。
 * この 2 つの口を鍵なしで毎日呼ぶのは今は `vet402-surface-consistency-canary` だけ。ほかは呼んだときに混ざらないための登録。
 * vet402 リポに `vet402-` の UA を足したら、ここにも足す（tests/client-usage.test.ts がリポを走査して落とす）。
 */
export const SELF_MONITOR_NAMES: readonly string[] = [
  "vet402-surface-consistency-canary",
  "vet402-erc8004-check-canary",
  "vet402-observatory-bundle",
  "vet402-claims-canary",
  "vet402-observatory-l0",
  "vet402-observatory-l0-recheck",
  "vet402-observatory-l1",
  "vet402-observatory-nearai",
  "vet402-observatory-catalog",
  "vet402-verifier",
  "vet402-rwa-page",
  "vet402-state-snapshot",
  "vet402-weekly-facts",
  "vet402-gtm-weekly",
  "vet402-payer-balance",
  "vet402-diagnose",
  "vet402-presign-latency-probe",
  "vet402-wallets-reconcile",
  // scripts/skill-live-check.mjs が本番の curl に付ける。配布物の vet402-sdk/ とは別の名前。
  "vet402-skill-live",
  // scripts/forecast/archive-observations.ts が api.weather.gov に名乗る。vet402.com は呼ばない。
  "vet402-forecast",
];
/** Takeshi_Automation の監視が名乗る先頭（`kizuna-grant-figures/1` など）。社内の接頭辞で、配布物には使わない。 */
const SELF_MONITOR_PREFIX = "kizuna-";
/** UA の先頭の名前（product token）。`/`・空白・`(`・`;` の前まで。 */
const UA_NAME_RE = /^[^/\s(;]+/;

export const SELF_MONITOR_CLIENT = "self-monitor";
export const CRAWLER_CLIENT = "crawler";
export const SITE_CLIENT = "site";
export const BROWSER_CLIENT = "browser";
export const OTHER_CLIENT = "other";
/** 鍵なし枠で 429 になった呼び出し（2026-11-16 H-PRICE）。誰の呼び出しかは保存しない。 */
export const RATE_LIMITED_CLIENT = "rate_limited";
/**
 * 鍵なし decision の日の枠を超えて返した回数（2026-12-11）。レールがあれば HTTP 402、無ければ HTTP 429。
 * 誰の呼び出しかは保存しない。分あたりの 429（rate_limited）とは別の行。
 */
export const KEYLESS_DAILY_LIMIT_CLIENT = "keyless_daily_limit";
/**
 * 日の上限の本文の get_key_url（?ref=）から 7 日以内に鍵を作った回数（2026-12-13・src/lib/keyless-daily/limit-ref.ts）。
 * 誰の鍵かは保存しない。公開の数（/stats・/api/v1/usage/weekly・client-usage-public）には出さない。
 */
export const KEYLESS_LIMIT_REF_KEY_CLIENT = "keyless_limit_ref_key";
/**
 * 2026-12-14: 鍵なしの日の無料枠をその UTC 日に使い切った呼び手の数（呼び手 1 人 1 日に 1 回。無料の最後の 1 回を数えた時）。
 * route はその最後の 1 回の口。IP・ip_hash は持たない。週の表で keyless_caller_daily の上限超えの数と並べる（食い違いを見る）。
 */
export const KEYLESS_DAILY_LIMIT_REACHED_CLIENT = "keyless_daily_limit_reached";
/** 日の無料枠を使い切った呼び手が、同じ UTC 日に上限の後の 1 回払いを settle した回数（呼び手ごとに日に 1 回まで）。公開の数には出さない。 */
export const KEYLESS_LIMIT_PAID_SAME_DAY_CLIENT = "keyless_limit_paid_same_day";
/**
 * 日の上限まわりの社内の数（呼び出しの数ではない行）。200 の呼び出しの公開の数から除く（isKeylessLimitCounterClient）。
 * keyless_daily_limit は週の表で keyless_daily_limit_calls として別に出す。あとの 2 つはどこにも出さない。
 */
export const KEYLESS_LIMIT_COUNTER_CLIENTS: readonly string[] = [
  KEYLESS_DAILY_LIMIT_CLIENT,
  KEYLESS_LIMIT_REF_KEY_CLIENT,
  KEYLESS_LIMIT_PAID_SAME_DAY_CLIENT,
  KEYLESS_DAILY_LIMIT_REACHED_CLIENT,
];
export function isKeylessLimitCounterClient(client: string): boolean {
  return KEYLESS_LIMIT_COUNTER_CLIENTS.includes(client);
}
/** 版を持たない決まった名前。呼び手が増やせないので、1 日の種類の上限（MAX_CLIENTS_PER_DAY）の外に置く。 */
export const FIXED_CLIENTS: readonly string[] = [
  SELF_MONITOR_CLIENT,
  CRAWLER_CLIENT,
  SITE_CLIENT,
  BROWSER_CLIENT,
  OTHER_CLIENT,
  RATE_LIMITED_CLIENT,
  KEYLESS_DAILY_LIMIT_CLIENT,
  // 2026-12-13: 日の上限からの鍵の作成と同じ日の支払い。決まった名前にしないと、版つきの種類が上限に達した日に other へ寄って公開の数に混ざる。
  KEYLESS_LIMIT_REF_KEY_CLIENT,
  KEYLESS_LIMIT_PAID_SAME_DAY_CLIENT,
  KEYLESS_DAILY_LIMIT_REACHED_CLIENT,
];

/** 版は数字 3 組の semver（各 1〜3 桁）だけ。その後ろは UA の終わりか空白・`(`・`;`。プレリリース等は other。 */
const VERSION_RE = /^(\d{1,3}\.\d{1,3}\.\d{1,3})(?=$|[\s(;])/;
const CRAWLER_RE = /bot|crawl|spider|slurp/i;
/** UA のうち名前を選ぶために読む長さ。それより後ろは見ない（長い UA で正規表現を回さない）。 */
const UA_READ_CHARS = 512;
/**
 * 1 日に持つ**版つきの** client（`<配布物の名前>/<semver>`）の種類の上限。版は呼び手が名乗るので、上限を超えた
 * 新しい版はその日 `<名前>/other` に寄せる。決まった名前と `<名前>/other` は呼び手が増やせないので数に入れない
 * （決まった名前が先に並んでも、本物の版の枠は減らない）。UA を変えながら叩いても、1 日の行数は
 * (上限 + 配布物の数の other + 決まった名前) × ルート数で止まる。
 */
export const MAX_CLIENTS_PER_DAY = 16;
/** 配布物の名前で始まるが版が上の形でないもの・上限を超えた版の寄せ先の末尾。版の文字列は保存しない。 */
const OTHER_VERSION = "other";
/** `vet402-hermes/` で始まるが版が上の形でないもの。 */
export const HERMES_OTHER_VERSION = `vet402-hermes/${OTHER_VERSION}`;

/**
 * vet402.com 自身の頁がブラウザから呼んだ要求か。`Sec-Fetch-Site: same-origin`（ブラウザが付け、頁の script は
 * 書き換えられない）か、Referer の origin が自サイト。どちらも無ければ false。値は保存しない。
 */
export function isOwnPageRequest(headers: Pick<Headers, "get">): boolean {
  if ((headers.get("sec-fetch-site") ?? "").trim().toLowerCase() === "same-origin") return true;
  const referer = headers.get("referer");
  if (!referer || referer.length > 2048) return false;
  try {
    return OWN_ORIGINS.has(new URL(referer).origin);
  } catch {
    return false;
  }
}

/**
 * User-Agent から保存する client の値を作る。返す値は `<配布物の名前>/<版>`・`<配布物の名前>/other`・
 * FIXED_CLIENTS のどれかだけで、UA の文字列そのものは返さない。`ownPage` は isOwnPageRequest の結果
 * （ブラウザの UA のときだけ効く）。
 */
export function clientUsageLabel(userAgent: string | null | undefined, ownPage = false): string {
  if (!userAgent) return OTHER_CLIENT;
  const ua = userAgent.slice(0, UA_READ_CHARS);
  for (const name of DISTRIBUTED_CLIENTS) {
    if (!ua.startsWith(`${name}/`)) continue;
    const m = VERSION_RE.exec(ua.slice(name.length + 1));
    return m ? `${name}/${m[1]}` : `${name}/${OTHER_VERSION}`;
  }
  if (isSelfMonitorUa(ua)) return SELF_MONITOR_CLIENT;
  if (CRAWLER_RE.test(ua)) return CRAWLER_CLIENT;
  if (ua.startsWith("Mozilla/")) return ownPage ? SITE_CLIENT : BROWSER_CLIENT;
  return OTHER_CLIENT;
}

/**
 * MCP の呼び手を寄せる先（2026-10-28）。版を持たない決まった名前なので、FIXED_CLIENTS と同じく
 * 1 日の種類の上限（MAX_CLIENTS_PER_DAY）の外に置く（clientUsageOverflowLabel が自分自身を返す）。
 */
export const MCP_CLIENTS: readonly string[] = ["grok-bot", "cursor", "claude", "chatgpt", "paybox"];

/** 小文字にした名前に当てる表（上から順に最初に当たったもの）。 */
const MCP_CLIENT_RULES: readonly { test: (s: string) => boolean; client: string }[] = [
  { test: (s) => s.includes("grok") || /\bsand\b/.test(s), client: "grok-bot" },
  { test: (s) => s.includes("cursor"), client: "cursor" },
  { test: (s) => s.includes("claude") || s.includes("anthropic"), client: "claude" },
  { test: (s) => s.includes("openai") || s.includes("chatgpt"), client: "chatgpt" },
  { test: (s) => s.includes("paybox") || s.includes("moonpay"), client: "paybox" },
];

/** 自社の道具の UA か（先頭の名前が SELF_MONITOR_NAMES にあるか、`kizuna-` で始まる）。clientUsageLabel と MCP で同じ規則。 */
function isSelfMonitorUa(ua: string): boolean {
  return ua.startsWith(SELF_MONITOR_PREFIX) || SELF_MONITOR_NAMES.includes(UA_NAME_RE.exec(ua)?.[0] ?? "");
}

/**
 * MCP の入口（`mcp:*` の route）だけの client の値。順は 2026-10-28 の指示どおり:
 *   1. vet402 の自分の確認（self-monitor）
 *   2. MCP の表（MCP_CLIENT_RULES: grok-bot・cursor・claude・chatgpt・paybox。小文字にして部分一致・上から最初に当たったもの）
 *   3. 既存の clientUsageLabel（配布物・crawler・site・browser・other）
 * 2 を 3 より先にするのは、`grok-bot/1.0` のように bot を含む MCP の呼び手を crawler に入れないため。
 * resolve・decision の route は clientUsageLabel のままで、この関数を通らない。
 * 生の値（clientInfo.name・UA）は返さない・保存しない。
 */
export function mcpClientUsageLabel(raw: string | null | undefined, ownPage = false): string {
  const ua = (raw ?? "").slice(0, UA_READ_CHARS);
  if (ua && isSelfMonitorUa(ua)) return SELF_MONITOR_CLIENT;
  const s = ua.toLowerCase();
  for (const rule of MCP_CLIENT_RULES) if (rule.test(s)) return rule.client;
  return clientUsageLabel(raw, ownPage);
}

/**
 * 掲載サイトの巡回・死活監視・調査の道具が名乗る語（2026-11-29・WORK_ORDERS「つないだのに道具を呼ばない」）。
 * 11/22〜11/28 の /mcp の要求の UA の 9 割近くが probe・indexer・liveness・registry などを名乗る巡回だった
 * （Vercel の requests ログで数えた）。`+https://…` の連絡先を UA に書くのも巡回の慣習なので含める。
 * MCP の initialize だけに使う。resolve・decision・tools/call の数え方は変えない。
 * index は語として独立したときだけ（LlamaIndex を巡回にしない）。research・inspector は実行環境や開発の道具の名前に入るので使わない。
 */
const MCP_PROBE_RE =
  /bot|crawl|spider|slurp|probe|prober|scan|\bindex\b|indexer|indexing|registry|directory|census|monitor|watch|liveness|uptime|health|check|observer|survey|verif|harvest|catalog|radar|archive|inventory|audit|sentinel|\+https?:\/\//i;

/**
 * mcp:initialize の client の値（2026-11-29）。clientInfo.name だけでは 11/22〜11/28 の 96% が other になり、
 * 巡回と実行環境を分けられなかった。返す値は今までと同じ決まった名前の中だけ（新しい名前を保存しない）。
 * 順:
 *   1. UA が自社の確認 → self-monitor
 *   2. clientInfo.name（`<name>/<version>`）を mcpClientUsageLabel に通し、MCP の表か配布物か self-monitor に当たればそれ
 *   3. UA を MCP の表に当てる（Cursor・Claude-User など、clientInfo が汎用の名前の実行環境）
 *   4. clientInfo.name か UA が巡回の語（MCP_PROBE_RE）を含む → crawler
 *   5. 2 の値（other・crawler・browser）
 * 生の値（clientInfo・UA）は返さない・保存しない。
 */
export function mcpInitializeUsageLabel(clientInfo: string | null | undefined, userAgent: string | null | undefined): string {
  const ua = (userAgent ?? "").slice(0, UA_READ_CHARS);
  if (ua && isSelfMonitorUa(ua)) return SELF_MONITOR_CLIENT;
  const byInfo = mcpClientUsageLabel(clientInfo);
  if (byInfo === SELF_MONITOR_CLIENT || MCP_CLIENTS.includes(byInfo) || byInfo.includes("/")) return byInfo;
  const uaLower = ua.toLowerCase();
  for (const rule of MCP_CLIENT_RULES) if (rule.test(uaLower)) return rule.client;
  const info = (clientInfo ?? "").slice(0, UA_READ_CHARS);
  if (MCP_PROBE_RE.test(info) || MCP_PROBE_RE.test(ua)) return CRAWLER_CLIENT;
  return byInfo;
}

/**
 * その日の種類が上限に達した後、新しい client を寄せる先。配布物の版は `<名前>/other`。
 * 決まった名前は自分自身（上限に関係なく自分の行に足す）。
 */
export function clientUsageOverflowLabel(client: string): string {
  if (FIXED_CLIENTS.includes(client) || MCP_CLIENTS.includes(client)) return client;
  const slash = client.indexOf("/");
  const name = slash > 0 ? client.slice(0, slash) : "";
  return (DISTRIBUTED_CLIENTS as readonly string[]).includes(name) ? `${name}/${OTHER_VERSION}` : OTHER_CLIENT;
}

/** safePay の印（`vet402-sdk/<版>` の後ろに空白で区切った語。`safePay/<版>` の形も受ける）。大文字小文字は区別する。 */
const SAFEPAY_TOKEN_RE = /\ssafePay(?=$|[\s/(;])/;
const SDK_UA_PREFIX = "vet402-sdk/";

/** UA が SDK の safePay の呼び出しか（`vet402-sdk/<版> safePay`）。生の UA は返さない・保存しない。 */
export function isSafePayUserAgent(userAgent: string | null | undefined): boolean {
  if (!userAgent) return false;
  const ua = userAgent.slice(0, UA_READ_CHARS);
  if (!ua.startsWith(SDK_UA_PREFIX)) return false;
  return SAFEPAY_TOKEN_RE.test(ua.slice(SDK_UA_PREFIX.length));
}

/** 数える route。SDK の safePay の REST 呼び出しだけ rest:safepay にする（MCP の route は変えない）。 */
export function usageRouteFor(userAgent: string | null | undefined, route: ClientUsageRoute): ClientUsageRoute {
  if (route.startsWith("mcp:")) return route;
  return isSafePayUserAgent(userAgent) ? SAFEPAY_USAGE_ROUTE : route;
}

/** 1 件を加算する単文 upsert。失敗はログへ出して捨てる（呼び手へ投げない）。 */
export function upsertClientUsageNetwork(
  client: string,
  route: ClientUsageRoute,
  network: string,
  now: Date = new Date(),
): Promise<void> {
  let db: ReturnType<typeof getDb>;
  try {
    db = getDb();
  } catch (error) {
    logAndSwallowSafe("client_usage_network.record")(error);
    return Promise.resolve();
  }
  if (!db) return Promise.resolve();
  const day = now.toISOString().slice(0, 10);
  const overflow = clientUsageOverflowLabel(client);
  let pending: PromiseLike<unknown>;
  try {
    pending = db.execute(
      sql`INSERT INTO client_usage_daily_network (day, client, route, network, count)
          SELECT ${day}::date,
                 CASE WHEN EXISTS (SELECT 1 FROM client_usage_daily WHERE day = ${day}::date AND client = ${client})
                        OR (SELECT count(DISTINCT client) FROM client_usage_daily
                             WHERE day = ${day}::date AND position('/' in client) > 0 AND client NOT LIKE '%/other') < ${MAX_CLIENTS_PER_DAY}
                      THEN ${client} ELSE ${overflow} END,
                 ${route}, ${network}, 1
          ON CONFLICT (day, client, route, network) DO UPDATE SET count = client_usage_daily_network.count + 1`,
    );
  } catch (error) {
    logAndSwallowSafe("client_usage_network.record")(error);
    return Promise.resolve();
  }
  return Promise.resolve(pending)
    .then(() => undefined)
    .catch(logAndSwallowSafe("client_usage_network.record"));
}

/** 1 件を加算する単文 upsert。失敗はログへ出して捨てる（呼び手へ投げない）。 */
export function upsertClientUsage(client: string, route: ClientUsageRoute, now: Date = new Date()): Promise<void> {
  let db: ReturnType<typeof getDb>;
  try {
    db = getDb();
  } catch (error) {
    logAndSwallowSafe("client_usage.record")(error);
    return Promise.resolve();
  }
  if (!db) return Promise.resolve();
  const day = now.toISOString().slice(0, 10);
  const overflow = clientUsageOverflowLabel(client);
  let pending: PromiseLike<unknown>;
  try {
    // その日に既にある client はそのまま、新しい client は版つきの種類が上限未満のときだけ。それ以外は overflow へ寄せる
    // （決まった名前と `<名前>/other` は overflow が自分自身なので、どちらの枝でも自分の行に足される）。
    // 上限に数えるのは版つきの client だけ（`/` を含み、末尾が `/other` でないもの）。
    pending = db.execute(
      sql`INSERT INTO client_usage_daily (day, client, route, count)
          SELECT ${day}::date,
                 CASE WHEN EXISTS (SELECT 1 FROM client_usage_daily WHERE day = ${day}::date AND client = ${client})
                        OR (SELECT count(DISTINCT client) FROM client_usage_daily
                             WHERE day = ${day}::date AND position('/' in client) > 0 AND client NOT LIKE '%/other') < ${MAX_CLIENTS_PER_DAY}
                      THEN ${client} ELSE ${overflow} END,
                 ${route}, 1
          ON CONFLICT (day, client, route) DO UPDATE SET count = client_usage_daily.count + 1`,
    );
  } catch (error) {
    logAndSwallowSafe("client_usage.record")(error);
    return Promise.resolve();
  }
  return Promise.resolve(pending)
    .then(() => undefined)
    .catch(logAndSwallowSafe("client_usage.record"));
}

/** Authorization ヘッダが空か（鍵なしの呼び出しか）。decision ルートの admit と同じ見方（空白だけは空）。 */
export function isKeylessRequest(headers: Pick<Headers, "get">): boolean {
  return (headers.get("authorization") ?? "").trim() === "";
}

/**
 * ルートから呼ぶ入口。鍵なしで、枠を消費したまま成功の応答（200）を返す呼び出しのときだけ呼ぶ（呼ぶ場所はルートが決める）。
 * Authorization ヘッダが付いた呼び出しは、ここでも数えない（ルートの確かめ漏れに備えた二重の関門）。
 * 応答の後に 1 件を加算する。同期的に返り、例外を外へ出さない。
 */
export function recordClientUsage(headers: Headers, route: ClientUsageRoute, usageNetwork?: string): void {
  try {
    if (!isKeylessRequest(headers)) return;
    const userAgent = headers.get("user-agent");
    const client = clientUsageLabel(userAgent, isOwnPageRequest(headers));
    const counted = usageRouteFor(userAgent, route);
    const now = new Date();
    const network = usageNetwork?.trim();
    // 2026-12-07: browser（他のサイトの頁から呼ばれたもの）だけ、呼んだ頁のホスト名も数える（client-referer.ts）。
    const refererHost = client === "browser" ? pageHost(headers) : null;
    runAfterResponse(async () => {
      await upsertClientUsage(client, counted, now);
      if (network) await upsertClientUsageNetwork(client, counted, network, now);
      if (refererHost) await upsertClientReferer(counted, refererHost, now);
    });
  } catch (error) {
    logAndSwallowSafe("client_usage.schedule")(error);
  }
}

/**
 * 鍵なし公開ルートが IP 枠で 429 を返したときだけ呼ぶ。client は常に rate_limited。ヘッダは読まない。
 */
export function recordRateLimitedClientUsage(route: ClientUsageRoute): void {
  try {
    const now = new Date();
    runAfterResponse(() => upsertClientUsage(RATE_LIMITED_CLIENT, route, now));
  } catch (error) {
    logAndSwallowSafe("client_usage.schedule")(error);
  }
}

/**
 * 鍵なしの呼び出しが日の枠を超えたときだけ呼ぶ（HTTP 402 でも 429 でも、MCP の isError でも 1 回）。client は常に keyless_daily_limit。
 * route は呼ばれた口（HTTP は上限を掛けた口: rest:decision・decision、2026-12-14 から rest:check。MCP は mcp:<道具> か mcp:other_tool）。
 * ヘッダは読まない。IP・ip_hash・UA は渡さない。
 * 失敗はログへ出して捨て、日の枠の返事には影響しない。
 */
export function recordKeylessDailyLimitClientUsage(route: ClientUsageRoute): void {
  try {
    const now = new Date();
    runAfterResponse(() => upsertClientUsage(KEYLESS_DAILY_LIMIT_CLIENT, route, now));
  } catch (error) {
    logAndSwallowSafe("client_usage.schedule")(error);
  }
}

/**
 * 日の無料枠の最後の 1 回（数えた後の count が上限ちょうど）を数えたときだけ呼ぶ。client は常に keyless_daily_limit_reached。
 * 同じ呼び手の同じ日は 1 回だけ（count が上限ちょうどになるのは 1 回）。IP・ip_hash・UA は渡さない。失敗は捨てる。
 */
export function recordKeylessDailyLimitReachedClientUsage(route: ClientUsageRoute): void {
  try {
    const now = new Date();
    runAfterResponse(() => upsertClientUsage(KEYLESS_DAILY_LIMIT_REACHED_CLIENT, route, now));
  } catch (error) {
    logAndSwallowSafe("client_usage.schedule")(error);
  }
}

/**
 * MCP の入口から呼ぶ（2026-10-28）。HTTP 200 で答えた initialize と tools/call のときだけ route が呼ぶ。
 * client は mcpClientUsageLabel が選んだ名前。MCP は鍵を持たないので Authorization の有無で分けない
 * （api_usage と二重に数えることが無い）。応答の後に 1 件を加算し、例外を外へ出さない。
 */
export function recordMcpUsage(client: string, route: McpUsageRoute, usageNetwork?: string): void {
  try {
    const now = new Date();
    const network = usageNetwork?.trim();
    runAfterResponse(async () => {
      await upsertClientUsage(client, route, now);
      if (network) await upsertClientUsageNetwork(client, route, network, now);
    });
  } catch (error) {
    logAndSwallowSafe("client_usage.schedule")(error);
  }
}
