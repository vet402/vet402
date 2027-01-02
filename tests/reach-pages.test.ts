// 困りごとの文を題にした頁・確かめ方の頁・届いた率の分母の 1 文（2026-12-28）。
import "./helpers/css-module-stub";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import nextConfig from "../next.config";
import { GET as getStill402Md } from "@/app/errors/md/x402-keeps-returning-402-after-payment/route";
import sitemap from "@/app/sitemap";
import { DeliveryShareNote } from "@/components/site/DeliveryShareNote";
import { ErrorTable } from "@/components/errors/ErrorTable";
import { CHECK_SELLER } from "@/components/site/x402-answers";
import { ASSERTIVE_TERMS } from "@/lib/claims/extract";
import { L1_FRESH_DAYS } from "@/lib/decision/rules";
import { renderCheckASellerMarkdown } from "@/lib/markdown/public-pages";
import { DELIVERY_SHARE_NOTE, DELIVERY_SHARE_PAGES, deliveryShareNoteMarkdown } from "@/lib/observatory/delivery-share-note";
import { SITE_URL } from "@/lib/site-url";
import { X402_ERRORS, x402ErrorBySlug, x402ErrorPath } from "@/lib/x402-errors/catalog";
import { AFTER_PAY_CHECK, AUTHORIZATION_CHECK } from "@/lib/x402-errors/commands";
import type { X402ErrorCounts } from "@/lib/x402-errors/counts";
import { INDEX_COLUMN_LABELS, INDEX_COLUMNS } from "@/lib/x402-errors/index-columns";
import { renderX402ErrorsMarkdown } from "@/lib/x402-errors/markdown";
import { renderStill402Markdown, STILL_402, STILL_402_PATH, STILL_402_SEEN } from "@/lib/x402-errors/still-402";
import {
  CHECK_SELLER_BEFORE_SIGN_CODE,
  CHECK_SELLER_COMMAND,
  CHECK_SELLER_COMMAND_NOTE,
  CHECK_SELLER_FIND_COMMAND,
  CHECK_SELLER_INDEX_SHORT,
  CHECK_SELLER_PRESIGN_COMMAND,
  CHECK_SELLER_PROBE_COMMAND,
  CHECK_SELLER_PROBE_COMMAND_GET,
  CHECK_SELLER_QUICK_STEPS,
  CHECK_SELLER_SECTIONS,
  CHECK_SELLER_STEPS,
} from "@/lib/x402/check-a-seller-sections";
import { REFUNDS_LEAD_ANSWER } from "@/lib/x402/refunds-answers";
import { WAYS_LEAD, WAYS_TABLE_CHECKED, WAYS_TABLE_HEAD, WAYS_TABLE_ROWS } from "@/lib/x402/ways-to-check-table";

const read = (p: string) => readFileSync(p, "utf8");
const SEEN = { payments: 4, listings: 3, payees: 2, settled: 1 };
const COUNTS: X402ErrorCounts = { from: "2026-10-29T00:00:00Z", readAt: "2026-12-28T00:00:00Z", bySlug: Object.fromEntries(STILL_402_SEEN.map((s) => [s, SEEN])) };
const strings = (v: unknown): string[] => (typeof v === "string" ? [v] : Array.isArray(v) ? v.flatMap(strings) : v && typeof v === "object" ? Object.values(v).flatMap(strings) : []);

test("困りごとの頁: 題は困りごとの文、冒頭で金の状態を断定せず、確かめる前に署名を勧めない", () => {
  assert.equal(STILL_402.title, "I paid an x402 API and got 402 again. Did the money move?");
  // 検索の画面で題が切れても問いが読めるよう、店名の前の題だけを 60 字に収める。
  assert.ok(STILL_402.title.length <= 60 && STILL_402.description.length <= 160);
  assert.match(STILL_402.lead[0]!, /does not tell you whether the money moved/);
  assert.match(STILL_402.lead[1]!, /check on chain .* before you sign another one/);
  assert.match(STILL_402.lead[1]!, /PAYMENT-RESPONSE|authorization check/i);
  const text = strings({ ...STILL_402, lead: STILL_402.lead }).join("\n");
  assert.doesNotMatch(text, /\b(retry the payment|pay again|try the payment again)\b/i);
  for (const s of strings(STILL_402).filter((x) => /\bsign (a|one) new\b/i.test(x))) assert.match(s, /EXPIRED UNUSED/, s);
  // 条件を直して署名し直す原因は、その欄だけを読んでも EXPIRED UNUSED を待つと分かる。
  for (const slug of ["insufficient-funds", "no-matching-payment-requirements"]) assert.match(STILL_402.causes.find((c) => (c.slugs as readonly string[]).includes(slug))!.fix, /^Wait until the check says EXPIRED UNUSED/, slug);
  assert.ok(STILL_402.next.some((s) => /EXPIRED UNUSED/.test(s)) && STILL_402.next.some((s) => /STILL OPEN, wait/.test(s)));
});

test("困りごとの頁: 原因ごとに 4 つの欄と、実在するエラー文の頁へのリンク", () => {
  assert.equal(STILL_402.causes.length, 6);
  for (const c of STILL_402.causes) {
    for (const v of [c.sign, c.money, c.check, c.fix]) assert.ok(v.length > 20, c.title);
    assert.match(c.money, /\b(may have|can settle|still exists|stays usable)\b/, `${c.title} は金を断定しない`);
    assert.ok(c.slugs.length > 0);
    for (const s of c.slugs) assert.ok(x402ErrorBySlug(s), s);
  }
});

test("困りごとの .md: 2 つの確かめと原因を全部出し、件数は読めた時だけ期間つきで出す", async () => {
  const md = renderStill402Markdown(COUNTS);
  assert.ok(md.startsWith(`# ${STILL_402.title}\n\n${STILL_402.lead[0]}`));
  assert.ok(md.indexOf(STILL_402.lead[1]!) > 0 && md.indexOf(STILL_402.lead[1]!) < md.indexOf("0xe94a0102"));
  assert.ok(md.indexOf("0xe94a0102") < md.indexOf("## Full check"));
  assert.ok(md.includes(AUTHORIZATION_CHECK) && md.includes(AFTER_PAY_CHECK));
  for (const c of STILL_402.causes) {
    assert.ok([c.title, c.sign, c.money, c.check, c.fix].every((s) => md.includes(s)), c.title);
    for (const s of c.slugs) assert.ok(md.includes(`${SITE_URL}${x402ErrorPath(s)}.md`));
  }
  assert.equal(md.match(/From 2026-10-29 to 2026-12-28 \(UTC\)/g)?.length, STILL_402_SEEN.length);
  const unread = renderStill402Markdown(null);
  assert.ok(unread.includes(STILL_402.seenUnread));
  assert.doesNotMatch(unread, /\(UTC\)/);
  const res = await getStill402Md();
  assert.equal(res.headers.get("link"), `<${SITE_URL}${STILL_402_PATH}>; rel="canonical"`);
  const rewrites = (await nextConfig.rewrites!()) as { beforeFiles?: { source: string }[] } | { source: string }[];
  assert.ok(JSON.stringify(rewrites).includes('"/errors/:slug.md"'));
});

test("索引の表と .md: 全部のエラー文に「金は動いたか」と「次」があり、頁より強く言わない", () => {
  assert.deepEqual(Object.keys(INDEX_COLUMNS).sort(), X402_ERRORS.map((e) => e.slug).sort());
  const md = renderX402ErrorsMarkdown();
  const html = renderToStaticMarkup(
    createElement(ErrorTable, { rows: X402_ERRORS.map((e) => ({ ...e, href: x402ErrorPath(e.slug), ...INDEX_COLUMNS[e.slug]! })), label: "", note: "", none: "", noneHref: "/errors" }),
  ).replace(/&#x27;/g, "'");
  assert.ok(md.includes(`| ${INDEX_COLUMN_LABELS.money} | ${INDEX_COLUMN_LABELS.next} |`));
  for (const e of X402_ERRORS) {
    const c = INDEX_COLUMNS[e.slug]!;
    if (e.money === "signed") assert.match(c.money, /may have|does not say|if you had not signed yet/, e.slug);
    else assert.match(c.money, /signed nothing/, e.slug);
    assert.ok(md.includes(`| ${c.money} | ${c.next} |`), e.slug);
    assert.ok(html.includes(c.money) && html.includes(c.next), e.slug);
  }
});

test("索引と、エラー文の頁と、困りごとの頁がつながり、sitemap と llms.txt に載る", async () => {
  assert.match(read("src/app/errors/page.tsx"), /href=\{STILL_402_PATH\}/);
  assert.match(read("src/app/errors/[slug]/page.tsx"), /href=\{STILL_402_PATH\}/);
  assert.match(read("src/app/errors/x402-keeps-returning-402-after-payment/page.tsx"), /href=\{X402_ERRORS_PATH\}/);
  assert.ok(renderX402ErrorsMarkdown().includes(`${SITE_URL}${STILL_402_PATH}.md`));
  assert.ok((await sitemap()).some((e) => e.url === `${SITE_URL}${STILL_402_PATH}`));
  const llms = read("public/llms.txt");
  assert.ok(llms.includes(`https://vet402.com${STILL_402_PATH})`) && llms.includes(`https://vet402.com${STILL_402_PATH}.md`));
});

test("check-a-seller: 先頭に番号つき 3 手と presign、detail に 4 手、表は後ろ、Check by URL に check コマンド", () => {
  assert.equal(CHECK_SELLER_QUICK_STEPS.length, 3);
  assert.equal(CHECK_SELLER_STEPS.length, 4);
  assert.match(CHECK_SELLER_COMMAND, /^curl -sLG 'https:\/\/vet402\.com\/api\/v1\/check' --data-urlencode 'url=https:\/\/[^'\s]+'$/);
  assert.match(CHECK_SELLER_COMMAND_NOTE, /' as %27/);
  assert.doesNotMatch(CHECK_SELLER_PROBE_COMMAND, /kizuna-pages/);
  assert.match(
    CHECK_SELLER_STEPS[2]!,
    /ALLOW: go to step 4\. WARN: hold .* BLOCK: do not pay\. NO RECORD .* Unknown, neither good nor bad\..* NOT CHECKED .* do not pay on it\./,
  );
  const md = renderCheckASellerMarkdown();
  const head = md.slice(0, md.indexOf("## The same check by hand"));
  const detail = md.slice(md.indexOf("## The same check by hand"));
  assert.ok(head.includes(CHECK_SELLER_FIND_COMMAND) && head.includes(CHECK_SELLER_PRESIGN_COMMAND) && head.includes(CHECK_SELLER_INDEX_SHORT));
  assert.ok(head.includes(CHECK_SELLER_BEFORE_SIGN_CODE));
  assert.ok(head.includes(CHECK_SELLER_PROBE_COMMAND_GET) && head.includes(CHECK_SELLER_PROBE_COMMAND));
  assert.doesNotMatch(head, /^## 1\. /m);
  assert.ok(!head.includes("| resource.url |") && md.includes("| resource.url |"));
  assert.ok(md.includes("## The same check by hand"));
  for (const s of CHECK_SELLER_STEPS) assert.ok(detail.includes(s), s);
  const checkBlock = md.slice(md.indexOf(`## ${CHECK_SELLER_SECTIONS.checkByUrl.title}`));
  assert.ok(checkBlock.includes(CHECK_SELLER_COMMAND));
  assert.ok(checkBlock.includes(CHECK_SELLER_COMMAND_NOTE));
  const page = read("src/app/x402/check-a-seller/page.tsx");
  assert.ok(page.indexOf("CHECK_SELLER_QUICK_STEPS") < page.indexOf("CHECK_SELLER_STEPS"));
  assert.ok(page.includes("CHECK_SELLER_FIELD_TABLE_ROWS") && page.includes("CHECK_SELLER_PRESIGN_COMMAND"));
});

test("比較の表: 種類で比べ、vet402 の足りない所も書き、製品名を書かない", () => {
  for (const row of WAYS_TABLE_ROWS) {
    assert.equal(row.length, WAYS_TABLE_HEAD.length);
  }
  assert.doesNotMatch(strings(WAYS_TABLE_ROWS).join("\n"), /x402scan|watch402|coinbase|stripe/i);
  const own = WAYS_TABLE_ROWS.find((r) => /vet402/.test(r[0]!))!;
  assert.match(own[3]!, /have no record.*no promise.*30 days/);
  assert.equal(L1_FRESH_DAYS, 30);
  // 日付は、確かめた物の名と一緒に 1 か所だけ。表の全部の行を確かめたとは書かない。
  assert.doesNotMatch(strings([WAYS_TABLE_HEAD, WAYS_TABLE_ROWS]).join("\n"), /20\d\d-|checked/i);
  assert.match(WAYS_TABLE_CHECKED, /^Checked on \d{4}-\d{2}-\d{2}: the first two rows against .* and the quotes/);
  assert.match(read("src/app/x402/ways-to-check-a-seller/page.tsx"), /WAYS_TABLE_ROWS\.map/);
});

test("届いた率の分母: 4 つの頁が同じ 1 文を出し、互いにリンクする。数は書かない", () => {
  assert.doesNotMatch(DELIVERY_SHARE_NOTE.replace(/vet402|4xx/g, ""), /\d/);
  const FILES: Record<string, string> = {
    "/x402/report/2026-11": "src/app/x402/report/2026-11/page.tsx",
    "/blog/do-x402-sellers-deliver-after-payment-2026-11": "src/app/blog/[slug]/page.tsx",
    "/track-record": "src/components/site/TrackRecordBody.tsx",
    "/x402/statistics": "src/app/x402/statistics/page.tsx",
  };
  assert.deepEqual(DELIVERY_SHARE_PAGES.map((p) => p.href).sort(), Object.keys(FILES).sort());
  for (const { href } of DELIVERY_SHARE_PAGES) {
    const src = read(FILES[href]!);
    assert.match(src, /<DeliveryShareNote self=/, href);
    assert.ok(src.includes(`"${href}"`), href);
    const html = renderToStaticMarkup(createElement(DeliveryShareNote, { self: href }));
    const text = html.replace(/&#x27;/g, "'");
    assert.ok(text.includes(DELIVERY_SHARE_NOTE));
    for (const other of DELIVERY_SHARE_PAGES) assert.equal(html.includes(`href="${other.href}"`), other.href !== href);
    assert.ok(deliveryShareNoteMarkdown(href).startsWith(DELIVERY_SHARE_NOTE));
  }
  assert.match(read("src/lib/observatory/track-record.ts"), /deliveryShareNoteMarkdown\(TRACK_RECORD_PATH\)/);
  assert.match(read("src/lib/markdown/public-pages.ts"), /deliveryShareNoteMarkdown\("\/x402\/statistics"\)/);
});

test("返金の頁: 見出しのすぐ下が答えで、返金の道が無いとは言わない", () => {
  const src = read("src/app/x402/refunds/page.tsx");
  const h1 = src.indexOf("<h1");
  assert.ok(src.indexOf("{REFUNDS_LEAD_ANSWER}") > h1 && src.indexOf("{REFUNDS_LEAD_ANSWER}") < src.indexOf("{REFUNDS_Q12_LEAD}"));
  assert.match(REFUNDS_LEAD_ANSWER, /can be refunded .*auth-capture.*only if the seller/);
  assert.doesNotMatch(REFUNDS_LEAD_ANSWER, /no refund|cannot be refunded|irreversible/i);
});

test("新しい文は公開の文の決まりに合う", () => {
  const texts = [STILL_402, INDEX_COLUMNS, CHECK_SELLER_STEPS, CHECK_SELLER_COMMAND_NOTE, CHECK_SELLER, WAYS_LEAD, WAYS_TABLE_CHECKED, WAYS_TABLE_HEAD, WAYS_TABLE_ROWS, DELIVERY_SHARE_NOTE, REFUNDS_LEAD_ANSWER].flatMap(strings);
  for (const t of texts) {
    assert.doesNotMatch(t, /\b(we|our|us)\b/i, t);
    assert.doesNotMatch(t, /[—–;]|, not |\b(guarantee|insurance|audited)/i, t);
    for (const term of ASSERTIVE_TERMS) assert.doesNotMatch(t.replace(/ only (if|after|when|for|once) /g, " "), term.pattern, `${term.name}: ${t}`);
  }
});

/** 署名し直す・払い直す・残高を足す・条件を直す、と言う文。禁止の文、「…する前に」、署名が無い時だけの文は除く。 */
const RESIGN = /\b(sign(ing)? (a |one |the )?(new|again|once more)|sign the new terms|pay (again|for the corrected)|add funds|top up|topped up|fix the sign|(add|put) (an|the) id\b)/i;
const SAFE = /^(Do not|If no earlier call|On a first request)\b|\b(before you|until you)\b/i;
const holes = (field: string): string[] =>
  /EXPIRED UNUSED/.test(field) ? [] : field.split(/(?<=\.)\s+/).filter((s) => RESIGN.test(s) && !SAFE.test(s));

test("エラー文の頁・索引・困りごとの頁: 署名し直す・残高を足すと言う欄は、同じ欄で EXPIRED UNUSED を待つ", () => {
  // 物差しが働くこと。
  assert.equal(holes("Check the chain. Then add an id under extensions and sign once more.").length, 1);
  assert.equal(holes("Fix the signing domain.").length, 1);
  assert.deepEqual(holes("Do not top up and sign again while it is open."), []);
  for (const e of X402_ERRORS) {
    const fields = [e.lead, ...e.next, e.signNow ?? "", INDEX_COLUMNS[e.slug]!.next, e.short];
    for (const f of fields) assert.deepEqual(holes(f), [], `${e.slug}: ${f}`);
  }
  for (const f of [...STILL_402.lead, ...STILL_402.next, ...STILL_402.causes.map((c) => c.fix)]) assert.deepEqual(holes(f), [], f);
});

test("/x402 の説明と手順の頁は、記録が読めない時も本文を出す。数字が本体の頁だけが読めない画面を出す", () => {
  const pages = readdirSync("src/app/x402", { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith("page.tsx"));
  const failing = pages.filter((f) => read(`src/app/x402/${f}`).includes("<PublicRecordsFailedPage")).sort();
  assert.deepEqual(failing, ["bazaar-price-drift/page.tsx", "chains/[slug]/sellers/page.tsx", "seller-disputes/page.tsx", "statistics/page.tsx"]);
  for (const f of ["check-a-seller", "ways-to-check-a-seller", "refunds", "seller-reputation-api", "trust-score", ".", "chains", "chains/[slug]"])
    assert.match(read(`src/app/x402/${f}/page.tsx`), /readDecoration\(\(\) => getObservatoryStatsCached\(\), null\)/, f);
});
