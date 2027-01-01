// 表とコードの載る記事 3 本（/blog/<slug> と .md。2026-12-28）。
import { KEYLESS_DAILY_CHECK_LIMIT_LABEL } from "@/lib/keyless-daily/config";
import "./helpers/css-module-stub";
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { NextRequest } from "next/server";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import sitemap from "@/app/sitemap";
import { generateMetadata } from "@/app/blog/[slug]/page";
import { GET as getMd } from "@/app/blog/md/[slug]/route";
import { GET as getRss } from "@/app/blog/rss.xml/route";
import { AnswerBody } from "@/components/blog/AnswerBody";
import { BEFORE_PAY_PASS, BEFORE_PAY_SCRIPT, BEFORE_PAYING_BLOCKS } from "@/lib/answers/before-paying";
import { answerBlocksMarkdown, renderAnswerMarkdown } from "@/lib/answers/markdown";
import { PAID_NO_RESPONSE_BLOCKS } from "@/lib/answers/paid-no-response";
import { ANSWER_PATHS, ANSWER_POSTS, BEFORE_PAYING_SLUG, PAID_NO_RESPONSE_SLUG, HISTOR_SLUG, SETTLE_WATCH_SLUG, WHICH_WORK_SLUG, X402_DOCTOR_SLUG } from "@/lib/answers/posts";
import { proxy } from "@/proxy";
import { GET as getNegotiated } from "@/app/md/[...path]/route";
import { AFTER_PAY_SAMPLE, SELLER_SAMPLE } from "@/lib/answers/samples";
import { inlineParts, type AnswerBlock } from "@/lib/answers/types";
import { whichWorkBlocks, whichWorkDescription } from "@/lib/answers/which-work";
import { getAllPosts } from "@/lib/blog";
import { ASSERTIVE_TERMS } from "@/lib/claims/extract";
import { buildTrackRecord, type TrackRecordRaw } from "@/lib/observatory/track-record";
import { TRACK_RECORD_UNREAD } from "@/lib/observatory/track-record-copy";
import { AUTHORIZATION_CHECK } from "@/lib/x402-errors/commands";
import nextConfig from "../next.config";
import { rewritePublished, rewriteSamples } from "../scripts/answers-refresh";

const RAW: TrackRecordRaw = {
  groups: [
    { grp: "after_content", payments: 2345, came_back: 2111, unconfirmed: 6, unsettled: 200, not_delivered: 1, held: 11, result_unseen: 22, median_days: 31.4, urls: 1202, url_pct: 90.1, hosts: 742, host_pct: 91.2 },
    { grp: "after_no_content", payments: 678, came_back: 123, unconfirmed: 5, unsettled: 444, not_delivered: 2, held: 77, result_unseen: 32, median_days: 8.6, urls: 438, url_pct: 23.21, hosts: 145, host_pct: 37.4 },
    { grp: "none", payments: 6789, came_back: 5432, unconfirmed: 38, unsettled: 1100, not_delivered: 17, held: 190, result_unseen: 50, median_days: null, urls: 4837, url_pct: 77.12, hosts: 2478, host_pct: 78.3 },
  ],
  left_out: { stopped: 924, waiting: 1, unfunded: 3 },
  misses: [],
};
const record = buildTrackRecord(RAW, "2027-01-02T03:04:05Z", "2027-03-03T04:05:06Z");
const bodies: Record<string, readonly AnswerBlock[]> = {
  [BEFORE_PAYING_SLUG]: BEFORE_PAYING_BLOCKS,
  [PAID_NO_RESPONSE_SLUG]: PAID_NO_RESPONSE_BLOCKS,
  [WHICH_WORK_SLUG]: whichWorkBlocks(record),
};
const measuredMd = answerBlocksMarkdown(whichWorkBlocks(record));
const unreadMd = answerBlocksMarkdown(whichWorkBlocks(null));
/** コードの囲みを除いた文。 */
const prose = (md: string) => md.replace(/```[\s\S]*?```/g, "");
const first = (blocks: readonly AnswerBlock[]) => answerBlocksMarkdown(blocks.slice(0, 1));

test("最初の段落だけで、署名してよい条件・もう一度署名してよい条件・調べ方が分かる", () => {
  assert.match(first(BEFORE_PAYING_BLOCKS), /Pay only if the token and network are ones you know, the price is under a cap your signing code enforces, and the address has not changed since you last paid\./);
  assert.match(first(PAID_NO_RESPONSE_BLOCKS), /A `no` there does not clear you to sign again\. Sign again only after the chain shows that the signed payment expired unused\./);
  for (const r of [record, null]) assert.match(first(whichWorkBlocks(r)), /^Check the record of the exact URL.*api\/v1\/check\?url=/);
});

test("署名の確かめは /errors と同じ 1 つのコード。答えの語は 4 つとも説明がある", () => {
  const md = answerBlocksMarkdown(PAID_NO_RESPONSE_BLOCKS);
  const codes = PAID_NO_RESPONSE_BLOCKS.flatMap((b) => (b.kind === "code" ? [b.code] : []));
  assert.deepEqual(codes.filter((c) => c.includes("authorizationState") || c.includes("e94a0102")), [AUTHORIZATION_CHECK]);
  for (const word of ["USED", "STILL OPEN", "EXPIRED UNUSED", "UNREADABLE"]) assert.ok(md.includes(`\n- \`${word}\` means`), word);
  assert.match(md, /`UNREADABLE` means this check cannot answer\. Do not sign on it\./);
  assert.match(md, /A reply without `summary\.do` is not a go-ahead\./);
});

test("測った数字は record から出る。別の record なら別の数字になる", () => {
  for (const text of [
    "content came back for 5,432 of the 6,789 first payments (80.0%) that vet402 sent in the 60 days to 2027-03-03",
    "the next one did 2,111 of 2,345 times (90.0%), and after a miss 123 of 678 times (18.1%)",
    "read on 2027-03-03 at 04:05 UTC and cover payments sent since 2027-01-02",
    "| Content came back | 2,345 | 2,111 | 90.0% | 91.2% |",
    "| No content | 678 | 123 | 18.1% | 37.4% |",
    "| No earlier payment | 6,789 | 5,432 | 80.0% | 78.3% |",
    "The 678 payments in the middle row went to 145 hosts.",
    "31.4 days in the first row and 8.6 days in the second",
    "Of 9,812 payments sent, 7,666 brought content back. The other 2,146:",
    "| No settled payment on record | 1,744 |",
    "| HTTP 4xx after the payment settled | 278 |",
    "| Result not seen by vet402 | 104 |",
    "error or an empty answer | 20 |",
    "For 49 of the answers with content",
  ]) assert.ok(measuredMd.includes(text), text);
  assert.equal(1744 + 278 + 104 + 20, 2146);
  assert.equal(
    whichWorkDescription(record),
    "vet402 paid x402 URLs itself. Content came back on 80.0% of first payments, 90.0% after a delivery and 18.1% after a miss. 60 days to 2027-03-03.",
  );
});

test("台帳が読めない時は、数字を 1 つも出さず、読めないと言う", () => {
  assert.ok(unreadMd.includes(TRACK_RECORD_UNREAD));
  // 無料の回数は台帳から読んだ数ではない。その 1 文だけを、丸ごと一致で 1 回あることを確かめてから外す。
  const freeRange = `The first ${KEYLESS_DAILY_CHECK_LIMIT_LABEL} calls per IP each UTC day are free.`;
  assert.equal(prose(unreadMd).split(freeRange).length, 2);
  assert.doesNotMatch(prose(unreadMd).replace(freeRange, ""), /%|\d,\d{3}|payments sent since|shares above|Numbers read on/);
  assert.equal(whichWorkDescription(null), null);
  // 数が足りない行は、率を出さず件数だけにする。
  const few = buildTrackRecord({ ...RAW, groups: RAW.groups.map((g) => ({ ...g, payments: 9, came_back: 8 })) }, record.since, record.retrievedAt);
  assert.doesNotMatch(first(whichWorkBlocks(few)), /%|too few/);
  assert.equal(whichWorkDescription(few), null);
});

test("件数が 0 の組は、その句を出さない（0 of 0 と書かない）", () => {
  const without = (...empty: string[]) =>
    first(whichWorkBlocks(buildTrackRecord({ ...RAW, groups: RAW.groups.filter((g) => !empty.includes(g.grp)) }, record.since, record.retrievedAt)));
  assert.match(without("after_no_content"), /the next one did 2,111 of 2,345 times \(90\.0%\)\. To see/);
  assert.match(without("after_content"), /to 2027-03-03\. To see/);
  assert.equal(without("none", "after_content", "after_no_content"), first(whichWorkBlocks(null)));
  for (const g of ["after_no_content", "after_content", "none"]) {
    const md = answerBlocksMarkdown(whichWorkBlocks(buildTrackRecord({ ...RAW, groups: RAW.groups.filter((x) => x.grp !== g) }, record.since, record.retrievedAt)));
    assert.doesNotMatch(md, /\b0 of (the )?0\b|The 0 payments/, g);
  }
});

test("見本の取り直し: 値だけが変わり、書き直した見本から同じ値が読める", () => {
  const src = readFileSync("src/lib/answers/samples.ts", "utf8");
  const next = { checkedAt: "2027-01-02T03:04Z", url: "https://seller.example/a", method: "GET", capUsd: "0.02", deliveredOn: "2027-01-01", payTo: `0x${"1".repeat(40)}`, priceUsd: "0.001" };
  const out = rewriteSamples(src, next);
  for (const [k, v] of Object.entries(next)) assert.ok(out.includes(`  ${k}: "${v}",`), k);
  const afterPay = (s: string) => s.slice(s.indexOf("export const AFTER_PAY_SAMPLE"));
  assert.equal(afterPay(out), afterPay(src));
  assert.equal(rewriteSamples(out, SELLER_SAMPLE), src);
  assert.match(rewritePublished(readFileSync("src/lib/answers/posts.ts", "utf8"), "2027-01-02"), /^const PUBLISHED = "2027-01-02";$/m);
  assert.throws(() => rewriteSamples(src, { ...next, url: 'https://seller.example/"' }));
});

test("測った率と件数は、どの記事のソースにも書いていない", () => {
  for (const f of readdirSync("src/lib/answers")) {
    assert.doesNotMatch(readFileSync(`src/lib/answers/${f}`, "utf8"), /\d+\.\d%|\b\d{1,3},\d{3}\b/, f);
  }
});

test("日付つきの見本の値は samples.ts の 1 か所だけにある", () => {
  const values = [SELLER_SAMPLE.checkedAt.slice(11, 16), SELLER_SAMPLE.url, SELLER_SAMPLE.payTo, SELLER_SAMPLE.priceUsd, SELLER_SAMPLE.deliveredOn, AFTER_PAY_SAMPLE.transaction];
  for (const f of readdirSync("src/lib/answers").filter((f) => f !== "samples.ts")) {
    const src = readFileSync(`src/lib/answers/${f}`, "utf8");
    for (const v of values) assert.equal(src.includes(v), false, `${f}: ${v}`);
  }
  const md = answerBlocksMarkdown(BEFORE_PAYING_BLOCKS);
  assert.ok(md.includes(BEFORE_PAY_PASS) && md.includes(`this answered \`${SELLER_SAMPLE.recommendation}\``));
});

// ---- 手順 1〜3 の台本を、にせの応答で動かす（網には出ない） ----
/** 見本の売り手は公開の時に取り直すので、額も見本から取る。 */
const AMOUNT = Math.round(Number(SELLER_SAMPLE.priceUsd) * 1e6);
const OFFER = { scheme: "exact", network: "eip155:8453", asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", payTo: SELLER_SAMPLE.payTo, amount: String(AMOUNT) };
const RECORD = {
  recommendation: "ALLOW",
  reason_codes: [] as string[],
  verified_terms: { network: OFFER.network, asset: OFFER.asset, pay_to: OFFER.payTo.toLowerCase(), amount: String(AMOUNT) },
};
type Fake = { offers?: object[]; inBody?: boolean; sellerStatus?: number; check?: object; checkStatus?: number; url?: string; cap?: string };

function runScript({ offers = [OFFER], inBody = false, sellerStatus = 402, check = RECORD, checkStatus = 200, url = "https://seller.example/a", cap = "0.01" }: Fake) {
  const terms = JSON.stringify({ x402Version: 2, accepts: offers });
  const fake = `import io, sys, urllib.request
class R(io.BytesIO):
    def __init__(self, u, status, headers, body):
        super().__init__(body.encode()); self.u, self.status, self.headers = u, status, headers
    def geturl(self): return self.u
def opened(req, timeout=None):
    assert "PAYMENT-SIGNATURE" not in str(req.header_items()).upper()
    if req.full_url.startswith("https://vet402.com/api/v1/check?"):
        return R(req.full_url, ${checkStatus}, {}, ${JSON.stringify(JSON.stringify(check))})
    return R(req.full_url, ${sellerStatus}, ${inBody ? "{}" : `{"payment-required": ${JSON.stringify(Buffer.from(terms).toString("base64"))}}`}, ${inBody ? JSON.stringify(terms) : '"{}"'})
urllib.request.urlopen = opened
exec(sys.stdin.read())`;
  const r = spawnSync("python3", ["-I", "-c", fake, url, "POST", cap], { input: BEFORE_PAY_SCRIPT, encoding: "utf8" });
  return (r.stdout + r.stderr).trim();
}

test("台本: ALLOW で条件が全部合った時だけ PASS を出す", () => {
  assert.equal(runScript({}), BEFORE_PAY_PASS);
  const terms = RECORD.verified_terms;
  const stops: [Fake, RegExp][] = [
    [{ check: { ...RECORD, recommendation: "WARN", reason_codes: ["l1_stale"] } }, /^STOP: vet402 says WARN \['l1_stale'\]$/],
    [{ check: { ...RECORD, recommendation: "BLOCK" } }, /^STOP: vet402 says BLOCK/],
    [{ check: { not_in_catalog: true, recommendation: null } }, /^STOP: vet402 says None/],
    [{ check: { ...RECORD, verified_terms: null } }, /^STOP: no delivered USDC purchase/],
    [{ check: { ...RECORD, verified_terms: { ...terms, pay_to: `0x${"1".repeat(40)}` } } }, /^STOP: payTo differs/],
    [{ check: { ...RECORD, verified_terms: { ...terms, amount: String(AMOUNT - 1) } } }, /^STOP: price is above the last/],
    [{ checkStatus: 402 }, /^STOP: no record read, HTTP 402$/],
    [{ cap: ((AMOUNT - 1) / 1e6).toFixed(6) }, /^STOP: price above my cap$/],
    [{ sellerStatus: 200 }, /^STOP: HTTP 200/],
    [{ inBody: true }, /^STOP: no x402 v2 terms in the PAYMENT-REQUIRED header$/],
    [{ url: "http://seller.example/a" }, /^STOP: plain http$/],
    [{ offers: [{ ...OFFER, network: "eip155:1" }] }, /^STOP: no exact USDC offer on Base$/],
    [{ offers: [{ ...OFFER, asset: `0x${"2".repeat(40)}` }] }, /^STOP: no exact USDC offer on Base$/],
    [{ offers: [{ ...OFFER, scheme: "upto" }] }, /^STOP: no exact USDC offer on Base$/],
  ];
  for (const [fake, want] of stops) assert.match(runScript(fake), want);
});

test("公開の文の決まり（we/our/us・ダッシュ・セミコロン・断定語・言い過ぎの語なし）", () => {
  const texts = [
    ...Object.values(bodies).map((b) => prose(answerBlocksMarkdown(b))),
    prose(unreadMd),
    ...ANSWER_POSTS.map((p) => `${p.title} ${p.description} ${p.seoTitle}`),
  ];
  for (const t of texts) {
    assert.doesNotMatch(t, /\b(we|our|us)\b/i);
    assert.doesNotMatch(t, /[—–;]|, not |\b(guarantee|insurance|audited)/i);
    for (const term of ASSERTIVE_TERMS) {
      const rest = t.replaceAll(" only if ", " ").replaceAll(" only after ", " ");
      assert.doesNotMatch(rest, term.pattern, term.name);
    }
  }
});

test("売り手の URL を渡す curl は単一引用符で、-L が付く。ALLOW の横に WARN と BLOCK の動きがある", () => {
  for (const [slug, blocks] of Object.entries(bodies)) {
    const md = answerBlocksMarkdown(blocks);
    for (const line of md.match(/^curl .*$/gm) ?? []) {
      // 自サイトの curl は転送を追う。売り手を読む curl は追わず、時間で切る。
      assert.match(line, line.includes("vet402.com") ? /^curl -sL / : /^curl -s --max-time 20 (?!.*(?: -\w*L|--location))/, line);
      if (line.includes("/api/v1/check?")) assert.match(line, /'https:\/\/vet402\.com\/api\/v1\/check\?url=[^']+'$/, line);
    }
    if (slug !== PAID_NO_RESPONSE_SLUG) assert.match(md, /Hold the payment on `WARN` and do not pay on `BLOCK`\./, slug);
  }
});

test("頁と .md は同じ中身。コードは 1 文字も変わらず、vet402.com のリンクは頁の中で押せる広さがある", () => {
  const unescape = (h: string) =>
    h.replace(/<[^>]+>/g, "").replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", '"').replaceAll("&#x27;", "'").replaceAll("&amp;", "&");
  for (const [slug, blocks] of Object.entries(bodies)) {
    const html = renderToStaticMarkup(createElement(AnswerBody, { blocks }));
    const text = unescape(html);
    for (const b of blocks) {
      const parts = b.kind === "code" ? [b.code] : b.kind === "table" ? [...b.head, ...b.rows.flat()] : "items" in b ? b.items : [b.text];
      for (const p of parts) assert.ok(text.includes(b.kind === "code" ? p : p.replaceAll("`", "")), `${slug}: ${p.slice(0, 60)}`);
    }
    for (const a of html.match(/<a [^>]*>/g) ?? []) assert.match(a, /href="\/[^"]+" class="doc-link relative py-4"/, a);
  }
  assert.deepEqual(inlineParts("See https://vet402.com/errors. Use `a.b`, then stop."), [
    { kind: "text", text: "See " },
    { kind: "url", text: "https://vet402.com/errors" },
    { kind: "text", text: ". Use " },
    { kind: "code", text: "a.b" },
    { kind: "text", text: ", then stop." },
  ]);
});

test("canonical・.md への案内・題と説明の長さ・sitemap・RSS・llms.txt・一覧", async () => {
  const urls = (await sitemap()).map((e) => e.url);
  const rss = await getRss().text();
  const llms = readFileSync("public/llms.txt", "utf8");
  const claims = readFileSync("tests/claims-registry.test.ts", "utf8");
  assert.deepEqual(ANSWER_POSTS.map((p) => p.slug), [BEFORE_PAYING_SLUG, PAID_NO_RESPONSE_SLUG, WHICH_WORK_SLUG, SETTLE_WATCH_SLUG, HISTOR_SLUG, X402_DOCTOR_SLUG]);
  for (const post of ANSWER_POSTS) {
    const url = `https://vet402.com/blog/${post.slug}`;
    const meta = await generateMetadata({ params: Promise.resolve({ slug: post.slug }) });
    assert.equal(meta.alternates?.canonical, url);
    assert.equal((meta.alternates?.types as Record<string, string>)["text/markdown"], `${url}.md`);
    assert.ok(`${meta.title} | vet402`.length <= 60, `${meta.title}`);
    assert.ok(meta.description!.length <= 160, `${meta.description!.length}`);
    assert.ok(urls.includes(url) && rss.includes(`<link>${url}</link>`) && llms.includes(`(${url})`) && llms.includes(`${url}.md`), post.slug);
    assert.ok(getAllPosts().includes(post), post.slug);
  }
  assert.ok(whichWorkDescription(record)!.length <= 160);
  for (const f of ["posts", "before-paying", "paid-no-response", "which-work", "settle-watch", "histor", "x402-doctor"]) assert.ok(claims.includes(`"${f}"`), f);
});

test("入口（proxy）は記事の .md を止めず、道具で読む頁の URL には同じ文字を返す。ほかの記事の .md は 404 のまま", async () => {
  const go = (path: string, accept: string) => proxy(new NextRequest(`https://vet402.com${path}`, { headers: { "user-agent": "curl/8.7.1", accept } }));
  assert.deepEqual(ANSWER_PATHS, ANSWER_POSTS.map((p) => `/blog/${p.slug}`));
  const llms = readFileSync("public/llms.txt", "utf8");
  for (const path of ANSWER_PATHS) {
    assert.ok(llms.includes(`https://vet402.com${path}.md`), path);
    const named = await go(`${path}.md`, "*/*");
    assert.equal(named.status, 200, path);
    assert.equal(named.headers.get("x-middleware-next"), "1", path);
    assert.equal((await go(path, "*/*")).headers.get("x-middleware-rewrite"), `https://vet402.com/md${path}`);
    assert.equal((await go(path, "text/html")).headers.get("x-middleware-rewrite"), null);
    const text = await getNegotiated(new Request(`https://vet402.com/md${path}`), { params: Promise.resolve({ path: path.slice(1).split("/") }) });
    assert.equal(text.status, 200, path);
    assert.match(text.headers.get("cache-control") ?? "", /no-store/);
    assert.ok((await text.text()).includes(`HTML: https://vet402.com${path}`), path);
  }
  assert.equal((await go("/blog/what-is-x402.md", "*/*")).status, 404);
});

test(".md は記事の頁を canonical に指す。読めない時の版は写しに残さない。.md の無い記事と無い slug は 404", async () => {
  const get = (slug: string) => getMd(new Request("https://vet402.com/x"), { params: Promise.resolve({ slug }) });
  const res = await get(BEFORE_PAYING_SLUG);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("link"), `<https://vet402.com/blog/${BEFORE_PAYING_SLUG}>; rel="canonical"`);
  assert.equal((await res.text()).trimEnd(), renderAnswerMarkdown(ANSWER_POSTS[0]!, BEFORE_PAYING_BLOCKS));
  const saved = process.env.DATABASE_URL;
  delete process.env.DATABASE_URL;
  try {
    const unread = await get(WHICH_WORK_SLUG);
    assert.equal(unread.headers.get("cache-control"), "no-store");
    assert.ok((await unread.text()).includes(TRACK_RECORD_UNREAD));
  } finally {
    if (saved !== undefined) process.env.DATABASE_URL = saved;
  }
  assert.equal((await get("what-is-x402")).status, 404);
  assert.equal((await get("nope")).status, 404);
  const rewrites = await nextConfig.rewrites!();
  const list = Array.isArray(rewrites) ? rewrites : (rewrites.afterFiles ?? []);
  assert.ok(list.some((r) => r.source === "/blog/:slug.md" && r.destination === "/blog/md/:slug"));
});
