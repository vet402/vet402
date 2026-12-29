// ============================================================
// 公開頁の利用件数（2026-11-09）— 第三者計装契約終了後の first-party 集計。
//
// ブラウザは /api/v1/site-events へ {e,p,r}（表にある utm_source が付いた時は u も・src/lib/site/utm-sources.ts）だけを送る。保存するのは (UTC 日, event, path, source, count) だけ。
// IP・User-Agent 文字列・生 URL・クエリ・cookie・識別子は保存しない。ヘッダは bot を除くか・同サイトかを見るためだけに読む。
// 応答を遅らせない: 書き込みは応答の後（runAfterResponse）。失敗はログへ出して捨てる。
// ============================================================
import { sql } from "drizzle-orm";
import { GUIDE_CHAINS } from "@/components/site/x402-guides";
import { getAllPosts } from "@/lib/blog";
import { OWN_ORIGINS } from "@/lib/decision/lookup-caller";
import { getDb } from "@/lib/db/client";
import { isMissingSchemaError } from "@/lib/db/pg-errors";
import { parseSellerHostParam } from "@/lib/sellers/host";
import { readSellerHostListed } from "@/lib/sellers/reader";
import { rowsOf } from "@/lib/settlements/upsert";
import { SITE_URL } from "@/lib/site-url";
import { runAfterResponse } from "@/lib/util/after-response";
import { logAndSwallowSafe } from "@/lib/util/log-safe";

/** track() と TrackView / TrackedLink が送るイベント名の正典。未知の名前は書かない。 */
export const SITE_EVENTS = [
  "page_view",
  "snippet_copy",
  "outbound_github",
  "outbound_npm",
  "outbound_x",
  "outbound_other",
  "contact_click",
  "lp_cta_click",
  "nav_click",
  "docs_click",
  "signup_started",
  "signup_completed",
  "api_key_created",
  "record_subscribe",
  "dispute_start",
  "pricing_cta_click",
  "signup_view",
  "signup_failed",
  "fix_first_open",
  "seller_page_view",
  "payee_lookup_view",
  "payee_view",
  "payee_scored",
  "lp_view",
  "observatory_view",
  "methodology_view",
  "faq_view",
  "docs_mcp_view",
  "docs_view",
  "openapi_click",
  "openapi_click_github",
  "lookup_view",
  "login_completed",
  "integrations_view",
  "billing_view",
  "connect_view",
  "for_agent_developers_view",
  "for_wallets_view",
  "for_operators_view",
  "trust_view",
  "wallets_view",
  "stats_view",
  "passport_view",
  "follow_click",
  "entry_before_pay",
  "entry_while_pay",
  "entry_after_pay",
  "home_paste_submit",
  "home_paste_invalid",
  "home_paste_error",
  "home_verdict",
  "home_cta",
  "home_result_state",
  "home_snippet_copy",
  "nav_check_click",
  "mcp_docs_first_prompt_copy",
  "mcp_html_redirect",
  "watch_sellers_interest",
  // 2026-12-08: seller funnel. The "Is this your listing?" link on a seller page, and whether a reservation
  // form (/sellers/plan, /watch) was recorded. source holds a fixed word (see waitlistSubmitSource), never what was typed.
  "seller_plan_click",
  "waitlist_submit_ok",
  "waitlist_submit_failed",
  // 2026-12-19: /sellers/plan?host= で一覧にある host だけ。source はその host（参照元ラベルではない）。公開集計には出さない。
  "seller_plan_host_view",
  // 2026-12-19: browser seller-plan funnel on /sellers/plan?host=. source is the host; not in public aggregates.
  "seller_plan_proof_issued",
  "seller_plan_proof_confirmed",
  "seller_plan_paid",
] as const;

/** home_result_state: stored in `source` (state word only, not a referrer host). */
export const HOME_RESULT_STATES = ["record", "same_host", "none", "invalid", "error"] as const;
export type HomeResultState = (typeof HOME_RESULT_STATES)[number];

const HOME_RESULT_STATE_SET: ReadonlySet<string> = new Set(HOME_RESULT_STATES);

export function homeResultStateSource(raw: string | null | undefined): HomeResultState | null {
  const s = (raw ?? "").trim().toLowerCase();
  if (HOME_RESULT_STATE_SET.has(s)) return s as HomeResultState;
  return null;
}

export type SiteEventName = (typeof SITE_EVENTS)[number];

const SITE_EVENT_SET: ReadonlySet<string> = new Set(SITE_EVENTS);

const GUIDE_CHAIN_SLUGS = new Set(GUIDE_CHAINS.map((c) => c.slug));

/** src/app/sitemap.ts の静的頁と、計測で exact に持つ追加パス。 */
const STATIC_SITE_PATHS: ReadonlySet<string> = new Set([
  "/",
  "/memo",
  "/docs/api",
  "/docs/mcp",
  "/connect",
  "/for/agent-developers",
  "/for/wallets",
  "/for/operators",
  "/trust",
  "/accuracy",
  "/leaderboard",
  "/status",
  "/observatory",
  "/observatory/state",
  "/observatory/methodology",
  "/payee",
  "/corrections",
  "/operator-log",
  "/rwa",
  "/faq",
  "/x402/stablecoin-payments",
  "/x402/check-a-seller",
  "/x402/chains",
  "/impact",
  "/decisions",
  "/operations",
  "/playground",
  "/ethonline",
  "/blog",
  "/signup",
  // 2026-11-29: 料金頁が other に落ちて、何人見たか数えられなかった。
  "/pricing",
  "/legal/terms",
  "/legal/privacy",
  "/legal/notice",
  "/about",
  "/dashboard",
  "/sellers",
  "/observatory/e",
  // 2026-12-08: these were counted as /sellers/[host] (and /watch as other), so plan views could not be told
  // apart from seller record views. Exact paths are checked before the /sellers/[host] pattern.
  "/sellers/plan",
  "/sellers/fix-first",
  "/watch",
]);

const BOT_UA_RE = /bot|crawl|spider|slurp|preview|headless|lighthouse/i;
const PATH_MAX = 64;

function stripPath(raw: string): string {
  let p = raw.trim();
  if (!p) return "/";
  const q = p.search(/[?#]/);
  if (q >= 0) p = p.slice(0, q);
  if (p.length > 1 && p.endsWith("/")) p = p.slice(0, -1);
  return p || "/";
}

const KNOWN_BLOG_SLUGS = () => new Set(getAllPosts().map((post) => post.slug));

const REAL_DOC_PATHS = new Set(["/docs/api", "/docs/mcp"]);

/**
 * 保存用の頁グループ。生の pathname を有限集合へ寄せる（最大 64 文字）。
 */
export function pathGroup(pathname: string): string {
  const p = stripPath(pathname);
  if (STATIC_SITE_PATHS.has(p)) return p.slice(0, PATH_MAX);

  const chain = /^\/x402\/chains\/([^/]+)$/.exec(p);
  if (chain) {
    return GUIDE_CHAIN_SLUGS.has(chain[1])
      ? `/x402/chains/${chain[1]}`.slice(0, PATH_MAX)
      : "/x402/chains/[chain]";
  }

  const blog = /^\/blog\/([^/]+)$/.exec(p);
  if (blog) {
    return KNOWN_BLOG_SLUGS().has(blog[1]) ? `/blog/${blog[1]}`.slice(0, PATH_MAX) : "/blog/[other]";
  }

  if (/^\/observatory\/e\/[^/]+$/.test(p)) return "/observatory/e/[id]";
  if (/^\/sellers\/[^/]+$/.test(p)) return "/sellers/[host]";
  if (/^\/x402\/sellers\/[^/]+$/.test(p)) return "/x402/sellers/[host]";
  if (/^\/payee\/[^/]+$/.test(p)) return "/payee/[address]";
  if (p === "/dashboard" || p.startsWith("/dashboard/")) return "/dashboard";

  const doc = /^\/docs\/([^/]+)$/.exec(p);
  if (doc) {
    const full = `/docs/${doc[1]}`;
    return REAL_DOC_PATHS.has(full) ? full : "/docs/[other]";
  }

  return "other";
}

/**
 * /sellers/<host> の生パスから、数える host を出す。
 * track() は props を送らないので、host は pathname（body の p）にしか無い。
 * pathGroup が /sellers/[host] に束ねる前の文字列を渡す。静的パス（/sellers/plan 等）と
 * parseSellerHostParam が落とす形（空・253 文字超・制御文字・ポート以外の記号）は null。
 * 小文字・前後空白・末尾の数値ポートは parseSellerHostParam が揃える。
 */
export function sellerPageViewHost(pathname: string): string | null {
  const p = stripPath(pathname);
  if (STATIC_SITE_PATHS.has(p)) return null;
  const m = /^\/sellers\/([^/]+)$/.exec(p);
  if (!m) return null;
  return parseSellerHostParam(m[1]);
}

/**
 * seller_plan_host_view 用。path が /sellers/plan で、r が parseSellerHostParam を通る host のときだけ返す。
 */
export function sellerPlanHostViewHost(pathname: string, refRaw: string): string | null {
  if (stripPath(pathname) !== "/sellers/plan") return null;
  return parseSellerHostParam(refRaw);
}

function hostSuffix(hostname: string, suffix: string): boolean {
  const h = hostname.toLowerCase();
  const s = suffix.toLowerCase();
  return h === s || h.endsWith(`.${s}`);
}

/**
 * 参照元ホスト名から保存用ラベルを選ぶ（ホスト文字列そのものは保存しない）。
 */
export function sourceLabel(referrerHost: string | null | undefined): string {
  const h = (referrerHost ?? "").trim().toLowerCase();
  // PageViewBeacon は参照元が空のとき "direct" を送る（ホスト名ではない）。other に落とさない（2026-11-09 本番の実測で発見）。
  if (!h || h === "direct") return "direct";
  // 2026-11-09 確認役の直し: クライアントは頁内の移動とイベントに r="internal" を送る。ホスト名ではないので
  // ここで受けないと other に落ち、来訪（S1）が頁内の移動の数だけ水増しされる。
  if (h === "internal" || h === "vet402.com" || h === "www.vet402.com") return "internal";
  if (hostSuffix(h, "gemini.google.com")) return "gemini";
  if (hostSuffix(h, "google.com") || hostSuffix(h, "google.co.uk") || /\.google\./.test(h)) return "google";
  if (hostSuffix(h, "bing.com")) return "bing";
  if (hostSuffix(h, "duckduckgo.com")) return "duckduckgo";
  if (hostSuffix(h, "search.yahoo.com") || hostSuffix(h, "yahoo.com") || /\.yahoo\./.test(h)) return "yahoo";
  if (h === "chatgpt.com" || h === "chat.openai.com") return "chatgpt";
  if (hostSuffix(h, "perplexity.ai")) return "perplexity";
  if (hostSuffix(h, "claude.ai")) return "claude";
  if (hostSuffix(h, "copilot.microsoft.com")) return "copilot";
  // 2026-11-27 SEO: answer engines that link out. Without these they were counted as "other".
  if (hostSuffix(h, "grok.com")) return "grok";
  if (hostSuffix(h, "chat.mistral.ai")) return "mistral";
  if (hostSuffix(h, "you.com")) return "you";
  if (hostSuffix(h, "kagi.com")) return "kagi";
  if (h === "t.co" || h === "x.com" || h === "twitter.com" || hostSuffix(h, "twitter.com")) return "x";
  if (hostSuffix(h, "github.com")) return "github";
  if (hostSuffix(h, "linkedin.com") || h === "lnkd.in") return "linkedin";
  if (hostSuffix(h, "reddit.com")) return "reddit";
  if (hostSuffix(h, "news.ycombinator.com")) return "hn";
  if (hostSuffix(h, "dev.to")) return "devto";
  if (hostSuffix(h, "npmjs.com")) return "npm";
  return "other";
}

function siteOrigins(): ReadonlySet<string> {
  const origins = new Set(OWN_ORIGINS);
  try {
    origins.add(new URL(SITE_URL).origin);
  } catch {
    /* SITE_URL is fixed in production */
  }
  return origins;
}

const SITE_ORIGINS = siteOrigins();

/**
 * 数える要求か。bot・クロスサイトの偽装 POST を除く。User-Agent と Origin / Sec-Fetch-Site だけを見る。
 */
export function shouldCount(headers: Pick<Headers, "get">): boolean {
  const ua = (headers.get("user-agent") ?? "").trim();
  if (!ua || BOT_UA_RE.test(ua)) return false;
  if ((headers.get("sec-fetch-site") ?? "").trim().toLowerCase() === "same-origin") return true;
  const origin = (headers.get("origin") ?? "").trim();
  if (origin && SITE_ORIGINS.has(origin)) return true;
  return false;
}

function upsertSiteEvent(event: string, path: string, source: string, now: Date): Promise<void> {
  let db: ReturnType<typeof getDb>;
  try {
    db = getDb();
  } catch (error) {
    logAndSwallowSafe("site_events.record")(error);
    return Promise.resolve();
  }
  if (!db) return Promise.resolve();
  const day = now.toISOString().slice(0, 10);
  let pending: PromiseLike<unknown>;
  try {
    pending = db.execute(
      sql`INSERT INTO site_events_daily (day, event, path, source, count)
          VALUES (${day}::date, ${event}, ${path}, ${source}, 1)
          ON CONFLICT (day, event, path, source) DO UPDATE SET count = site_events_daily.count + 1`,
    );
  } catch (error) {
    logAndSwallowSafe("site_events.record")(error);
    return Promise.resolve();
  }
  return Promise.resolve(pending)
    .then(() => undefined)
    .catch(logAndSwallowSafe("site_events.record"));
}

/** 1 件を加算する。未知の event は何もしない。 */
export function recordSiteEvent(payload: { event: string; path: string; source: string }): void {
  try {
    if (!SITE_EVENT_SET.has(payload.event)) return;
    const path = payload.path.slice(0, PATH_MAX);
    const source = payload.source.slice(0, 64);
    const now = new Date();
    runAfterResponse(() => upsertSiteEvent(payload.event, path, source, now));
  } catch (error) {
    logAndSwallowSafe("site_events.schedule")(error);
  }
}

/**
 * seller_page_view だけ、生パスの host を seller_page_views_daily に足す。
 * site_events_daily の (event, path, source) は recordSiteEvent のまま。
 * 一覧に無い host は足さない。判定はその host 1 件（readSellerHostListed）で、ボード全件は読まない。
 * 読み取りが失敗したときと、表が無い（42P01 / 42703）ときは挿入しない。
 */
export function recordSellerPageView(event: string, rawPath: string): void {
  try {
    if (event !== "seller_page_view") return;
    const host = sellerPageViewHost(rawPath);
    if (!host) return;
    const now = new Date();
    runAfterResponse(() => upsertSellerPageView(host, now));
  } catch (error) {
    logAndSwallowSafe("seller_page_views.schedule")(error);
  }
}

/**
 * seller_plan_host_view を site_events_daily に足す。一覧に無い host・形が不正・path が違うときは書かない。
 * page_view の数え方は変えない（別イベント）。
 */
export function recordSellerPlanHostView(pathRaw: string, refRaw: string): void {
  try {
    const host = sellerPlanHostViewHost(pathRaw, refRaw);
    if (!host) return;
    const now = new Date();
    runAfterResponse(() => upsertSellerPlanHostView(host, now));
  } catch (error) {
    logAndSwallowSafe("seller_plan_host_views.schedule")(error);
  }
}

async function upsertSellerPlanHostView(host: string, now: Date): Promise<void> {
  let db: ReturnType<typeof getDb>;
  try {
    db = getDb();
  } catch (error) {
    logAndSwallowSafe("seller_plan_host_views.record")(error);
    return;
  }
  if (!db) return;
  try {
    const listed = await readSellerHostListed(db, host);
    if (!listed) return;
  } catch (error) {
    if (isMissingSchemaError(error)) return;
    logAndSwallowSafe("seller_plan_host_views.list")(error);
    return;
  }
  await upsertSiteEvent("seller_plan_host_view", "/sellers/plan", host, now);
}

const SELLER_PLAN_FUNNEL_EVENTS = new Set([
  "seller_plan_proof_issued",
  "seller_plan_proof_confirmed",
  "seller_plan_paid",
]);

/**
 * seller_plan_proof_* from the page, and seller_plan_paid only after settlement. Same host gate as seller_plan_host_view.
 */
export function recordSellerPlanFunnelStep(pathRaw: string, refRaw: string, event: string): void {
  try {
    if (!SELLER_PLAN_FUNNEL_EVENTS.has(event)) return;
    const host = sellerPlanHostViewHost(pathRaw, refRaw);
    if (!host) return;
    const now = new Date();
    runAfterResponse(() => upsertSellerPlanFunnelStep(host, event, now));
  } catch (error) {
    logAndSwallowSafe("seller_plan_funnel.schedule")(error);
  }
}

async function upsertSellerPlanFunnelStep(host: string, event: string, now: Date): Promise<void> {
  let db: ReturnType<typeof getDb>;
  try {
    db = getDb();
  } catch (error) {
    logAndSwallowSafe("seller_plan_funnel.record")(error);
    return;
  }
  if (!db) return;
  try {
    const listed = await readSellerHostListed(db, host);
    if (!listed) return;
    // seller_plan_proof_issued stays countable before confirm: the page issues a challenge first, and that step happens before the host is proven.
    if (event === "seller_plan_proof_confirmed") {
      const proven = rowsOf(await db.execute(sql`SELECT 1 AS n FROM seller_plan_proofs WHERE host = ${host}`));
      if (proven.length === 0) return;
    }
    await upsertSiteEvent(event, "/sellers/plan", host, now);
  } catch (error) {
    if (isMissingSchemaError(error)) return;
    logAndSwallowSafe("seller_plan_funnel.record")(error);
  }
}

async function upsertSellerPageView(host: string, now: Date): Promise<void> {
  let db: ReturnType<typeof getDb>;
  try {
    db = getDb();
  } catch (error) {
    logAndSwallowSafe("seller_page_views.record")(error);
    return;
  }
  if (!db) return;
  try {
    const listed = await readSellerHostListed(db, host);
    if (!listed) return;
  } catch (error) {
    if (isMissingSchemaError(error)) return;
    logAndSwallowSafe("seller_page_views.list")(error);
    return;
  }
  const day = now.toISOString().slice(0, 10);
  try {
    await db.execute(
      sql`INSERT INTO seller_page_views_daily (day, host, count)
          VALUES (${day}::date, ${host}, 1)
          ON CONFLICT (day, host) DO UPDATE SET count = seller_page_views_daily.count + 1`,
    );
  } catch (error) {
    if (isMissingSchemaError(error)) return;
    logAndSwallowSafe("seller_page_views.record")(error);
  }
}
