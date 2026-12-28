// 道具で読む AI の入口（2026-12-28）: UA × Accept × 頁の表、HTML の先頭、.md の案内、/docs/sdk。
import "./helpers/css-module-stub";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { NextRequest } from "next/server";
import { proxy } from "@/proxy";
import * as mdRoute from "@/app/md/[...path]/route";
import { HTML_ENTRY_ATTRIBUTES } from "@/lib/front-door/html-entry";
import { DOCS_MD_PAGES, MD_ROUTE_PREFIX, NEGOTIATED_HEADER, PAGES_WITH_MD } from "@/lib/front-door/paths";
import { acceptsAnyText, isToolUserAgent } from "@/lib/front-door/tool-reader";
import { X402_ERRORS, x402ErrorPath } from "@/lib/x402-errors/catalog";
import { STILL_402_PATH } from "@/lib/x402-errors/still-402";

const read = (p: string) => readFileSync(p, "utf8");
const CHROME = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";
const CHROME_ACCEPT = "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8";

/** 道具の既定の名前。実物の既定値で書く。 */
const TOOLS = [
  "curl/8.7.1", "Wget/1.24.5", "python-requests/2.32.3", "python-httpx/0.27.0", "Python-urllib/3.12", "Python/3.12 aiohttp/3.10.5",
  "node", "undici", "axios/1.7.7", "Go-http-client/2.0", "Go-http-client/1.1", "Deno/2.1.4", "Bun/1.1.38", "agent-http/1.0", "my-agent/0.1", "research_agent",
];
/** 頁の HTML が要る相手: ブラウザ・リンクの絵を作る側・検索と AI の巡回・名前の無い物。 */
const PAGE_READERS = [
  CHROME,
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
  "Twitterbot/1.0",
  "Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)", "Slackbot 1.0 (+https://api.slack.com/robots)", "Slack-ImgProxy (+https://api.slack.com/robots)",
  "Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)",
  "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)", "facebookexternalhit/1.1;line-poker/1.0", "facebookexternalhit/1.1; kakaotalk-scrap/1.0; +https://devtalk.kakao.com/t/scrap/33984",
  "meta-externalagent/1.1 (+https://developers.facebook.com/docs/sharing/webmasters/crawler)", "meta-externalfetcher/1.1",
  "LinkedInBot/1.0 (compatible; Mozilla/5.0; Apache-HttpClient +http://www.linkedin.com)", "TelegramBot (like TwitterBot)", "WhatsApp/2.23.20.0 A", "SkypeUriPreview Preview/0.5",
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) SkypeUriPreview Preview/0.5 skype-url-preview@microsoft.com", "Pinterestbot/1.0", "redditbot/1.0", "Iframely/1.3.1 (+https://iframely.com/docs/about)",
  "Embedly/0.2", "http.rb/5.2.0 (Mastodon/4.3.0; +https://mastodon.social/)", "Bluesky Cardyb/1.1; +mailto:support@bsky.app", "Synapse (bot; +https://github.com/matrix-org/synapse)", "Mattermost-Bot/1.1",
  "got (https://github.com/sindresorhus/got)", "node-fetch/1.0 (+https://github.com/bitinn/node-fetch)", "node-fetch", "okhttp/4.12.0", "Java/17.0.2", "Apache-HttpClient/4.5.14 (Java/17)",
  "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)", "Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)", "Mozilla/5.0 (compatible; YandexBot/3.0)", "Baiduspider/2.0",
  "DuckDuckBot/1.1", "Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 (Applebot/0.1)", "Mozilla/5.0 AppleWebKit/537.36 (compatible; GPTBot/1.2; +https://openai.com/gptbot)", "CCBot/2.0", "ia_archiver",
  "python-requests/2.31 examplebot/1.0", "curl/8 link-preview", "axios/1.7 SomeCrawler", "vet402-surface-consistency-canary", "SomethingNew/1.0", "",
];
/** HTML を挙げない Accept。リンクの絵を作る側にも、これで来る物がある。 */
const ANY = [undefined, "", "*/*", "text/plain", "application/json, text/plain, */*", "*/*;q=0.8", "TEXT/PLAIN"];
/** HTML を挙げるか、文字も何でもよいとも言わない Accept。 */
const NOT_ANY = [CHROME_ACCEPT, "text/html", "TEXT/HTML, */*", "application/xhtml+xml, */*", "application/json", "image/*", "text/html;q=0.1, */*", "*/*;q=0", "text/plain;q=0"];

const PAGES: [string, string][] = [
  ["/", "/index.md"],
  ["/docs", "/docs/md/index"],
  ...DOCS_MD_PAGES.filter((p) => p !== "index" && p !== "sdk").map((p): [string, string] => [`/docs/${p}`, `/docs/md/${p}`]),
  ...PAGES_WITH_MD.map((p): [string, string] => [p, `${MD_ROUTE_PREFIX}${p}`]),
  ...X402_ERRORS.map((e): [string, string] => [x402ErrorPath(e.slug), `${MD_ROUTE_PREFIX}${x402ErrorPath(e.slug)}`]),
  [STILL_402_PATH, `${MD_ROUTE_PREFIX}${STILL_402_PATH}`],
];

const go = (path: string, ua: string, accept: string | undefined, method = "GET") =>
  proxy(new NextRequest(`https://vet402.com${path}`, { method, headers: { ...(ua === "" ? {} : { "user-agent": ua }), ...(accept === undefined ? {} : { accept }) } }));
const target = (res: Response) => res.headers.get("x-middleware-rewrite")?.replace("https://vet402.com", "") ?? null;

test("道具が HTML を挙げずに読むと、.md の双子がある頁は全部が文字になる", async () => {
  for (const [path, md] of PAGES)
    for (const ua of TOOLS)
      for (const accept of ANY) {
        const res = await go(path, ua, accept);
        assert.equal(target(res), md, `${path} | ${ua} | ${accept}`);
        assert.equal(res.headers.get(`x-middleware-request-${NEGOTIATED_HEADER}`), "1");
      }
  assert.equal(target(await go("/?ref=x", "curl/8.7.1", "*/*", "HEAD")), "/index.md");
});

test("ブラウザ・カードの取得・検索の巡回・知らない名前は、Accept が何でも HTML のまま", async () => {
  for (const [path] of PAGES)
    for (const ua of PAGE_READERS)
      for (const accept of [...ANY, ...NOT_ANY]) {
        const to = target(await go(path, ua, accept));
        // /docs の JSON への 308 は、この変更の前からの動き。
        assert.ok(to === null || (path === "/docs" && to === "/docs/json-redirect"), `${path} | ${ua} | ${accept} -> ${to}`);
      }
});

test("道具でも、HTML を挙げた時・文字を受けない時・GET と HEAD 以外は HTML のまま", async () => {
  for (const [path, md] of PAGES)
    for (const ua of TOOLS)
      for (const accept of NOT_ANY) assert.notEqual(target(await go(path, ua, accept)), md, `${path} | ${ua} | ${accept}`);
  for (const method of ["POST", "PUT", "DELETE", "OPTIONS"]) assert.equal(target(await go("/", "curl/8.7.1", "*/*", method)), null, method);
});

test("双子の無い頁と API は、道具で読んでも書き換えない", async () => {
  for (const path of ["/about", "/faq", "/pricing", "/dashboard", "/status", "/api/v1/check", "/llms.txt", "/index.md", "/docs/api/x", "/errors/a/b"]) assert.equal(target(await go(path, "curl/8.7.1", "*/*")), null, path);
});

test("名前と Accept の読み方", () => {
  for (const ua of TOOLS) assert.equal(isToolUserAgent(ua), true, ua);
  for (const ua of [...PAGE_READERS, "curlish/1.0", "nodeping", "reagent/1.0", "externalagent/1.0"]) assert.equal(isToolUserAgent(ua), false, ua);
  assert.equal(isToolUserAgent(null), false);
  for (const a of ANY) assert.equal(acceptsAnyText(a ?? null), true, String(a));
  for (const a of NOT_ANY) assert.equal(acceptsAnyText(a), false, a);
});

test("名指しの .md の route と、頁の URL で読める文字の頁の表が 1 対 1", () => {
  const found: string[] = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(join("src/app", dir), { withFileTypes: true })) {
      if (!e.isDirectory()) continue;
      if (e.name.endsWith(".md")) found.push(`${dir}/${e.name.slice(0, -3)}`);
      else walk(`${dir}/${e.name}`);
    }
  };
  walk("");
  assert.deepEqual(found.filter((p) => p !== "/index").sort(), [...PAGES_WITH_MD].sort());
});

test("頁の URL で選ばれた文字は、どのキャッシュにも残さず、名指しの .md と同じ中身", async () => {
  const at = async (path: string) => mdRoute.GET(new Request(`https://vet402.com${path}`), { params: Promise.resolve({ path: path.slice(1).split("/") }) });
  for (const path of ["/x402/glossary", "/errors", "/integrity", "/observatory/methodology", x402ErrorPath(X402_ERRORS[0]!.slug), STILL_402_PATH]) {
    const res = await at(path);
    assert.equal(res.status, 200, path);
    assert.match(res.headers.get("content-type") ?? "", /^text\/markdown/, path);
    assert.equal(res.headers.get("cache-control"), "private, no-store", path);
    assert.equal(res.headers.get("vary"), "Accept, User-Agent", path);
    assert.equal(res.headers.get("link"), `<https://vet402.com${path}>; rel="canonical"`);
  }
  const named = await (await import("@/app/x402/glossary.md/route")).GET().text();
  assert.equal(await (await at("/x402/glossary")).text(), named);
  for (const path of ["/errors/no-such-error", "/nothing"]) assert.equal((await at(path)).status, 404, path);
});

test("HTML の 1 つめのタグに、入口と判定の口の住所。書くのは在る物の住所だけ", () => {
  assert.deepEqual(HTML_ENTRY_ATTRIBUTES, {
    "data-text-version": "https://vet402.com/index.md",
    "data-check-api": "https://vet402.com/api/v1/check?url=",
    "data-openapi": "https://vet402.com/openapi-core.json",
  });
  // 1,024 バイトまでに文字コードの宣言が要る（HTML の決まり）。
  assert.ok(JSON.stringify(HTML_ENTRY_ATTRIBUTES).length < 300);
  assert.match(read("src/app/layout.tsx"), /<html\n\s+lang="en"\n\s+\{\.\.\.HTML_ENTRY_ATTRIBUTES\}/);
});

test("人の頁を見る計器は、HTML を名指しして読む", () => {
  for (const [file, line] of [
    ["scripts/uptime-cron.sh", /curl -sL -H 'Accept: text\/html' -o \/dev\/null --max-time 20/],
    ["scripts/smoke-production.sh", /curl -sSL -H 'Accept: text\/html' [^\n]*\/docs\/api"\)/],
    ["scripts/seo-verify.mjs", /headers: \{ accept: "text\/html" \}/],
    ["scripts/check-pages-db-down.mjs", /accept: "text\/html"/],
    ["scripts/ux5-measure.mjs", /accept: "text\/html"/],
  ] as const) assert.match(read(file), line, file);
});
