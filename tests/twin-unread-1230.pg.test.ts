// 別の網の掲載の判定を読めなかった時、その網の条件を「合うべき条件」にせず、読めなかったと言う（2026-12-30）。
// 「掲載が無い」「ALLOW」と混ぜない。TEST_DATABASE_URL 必須。
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { NextRequest } from "next/server";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { loadApprovalVet402Record } from "@/lib/approve/vet402-record";
import { canonicalUrl, endpointHash, payeeId, resourceId } from "@/lib/ids/canonical";
import { normalizeResourceKey } from "@/lib/observatory/catalog-source";
import { decisionCache } from "@/lib/decision/cache";
import { decide } from "@/lib/decision/decide";
import { twinOfDecision } from "@/lib/decision/twin-hold";
import { buildJudgment } from "@/lib/judgments/build";
import { mcpDeps } from "@/lib/mcp/deps";
import { checkSeller, safePayPlanOf, type CheckSellerDeps } from "@/lib/mcp/tools";
import { checkSellerOutput } from "@/lib/mcp/schemas";
import { handleCheck } from "@/lib/api/check-handler";
import { handlePresign } from "@/lib/api/presign-handler";
import { checkBatchAnswerFieldsFromSeller } from "@/lib/api/check-batch-handler";
import { __resetCheckSellerLatencyHelpersForTests } from "@/lib/api/check-seller-cache";
import { alternateEndpointRowsForResourceId } from "@/lib/resolve/lookup";
import { urlPrefixAnswerText } from "@/lib/url-prefix/answer";

const TEST_URL = process.env.TEST_DATABASE_URL;
const skip = !TEST_URL || !/localhost|127\.0\.0\.1/.test(TEST_URL);
if (!skip) process.env.DATABASE_URL = TEST_URL;
process.env.PROXY_HEADER_SOURCE = "generic";

const BASE = "eip155:8453";
const CELO = "eip155:42220";
const NET = {
  [BASE]: { asset: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", payTo: `0x${"ba".repeat(20)}`, amount: "10000" },
  [CELO]: { asset: "0xceba9300f2b948710d2653dd7b07f33a8b32118c", payTo: `0x${"ce".repeat(20)}`, amount: "20000" },
} as const;
type Net = keyof typeof NET;
const UNREAD = "vet402 could not read its verdict for this URL on Celo. Ask the person before paying on Celo.";

const HOST = "twin-unread-1230.example";
const LIKE = "00000000-0000-4000-9331-%";
const id = (n: number) => `00000000-0000-4000-9331-${String(n).padStart(12, "0")}`;
const urlOf = (path: string) => `https://${HOST}${path}`;
const db = () => getDb()!;
let seq = 0;

const wipe = async () => {
  await db().execute(sql`DELETE FROM x402_resource_aliases WHERE alias_id = ${"a1".repeat(32)}`);
  await db().execute(sql`DELETE FROM x402_l0_probes WHERE endpoint_id::text LIKE ${LIKE}`);
  await db().execute(sql`DELETE FROM x402_l1_purchases WHERE endpoint_id::text LIKE ${LIKE}`);
  await db().execute(sql`DELETE FROM x402_endpoints WHERE id::text LIKE ${LIKE}`);
};
async function listing(n: number, path: string, net: Net, probe: "pass" | "fail" = "pass", offers: Net[] = [net], payTo: string = NET[net].payTo) {
  const url = urlOf(path);
  const t = { ...NET[net], payTo };
  const accepts = JSON.stringify(offers.map((n) => ({ scheme: "exact", network: n, asset: NET[n].asset, amount: NET[n].amount, payTo: NET[n].payTo })));
  await db().execute(sql`
    INSERT INTO x402_endpoints (id, resource_key, resource_url, source, method, network, price_asset, pay_to, price_amount, raw_accepts, status, canonical_url, resource_id, endpoint_hash, payee_id, first_seen_at, last_seen_at)
    VALUES (${id(n)}::uuid, ${normalizeResourceKey(url)}, ${url}, ${`src${n}`}, 'GET', ${net}, ${t.asset}, ${t.payTo}, ${t.amount}, ${accepts}::jsonb, 'active',
            ${canonicalUrl(url)!.url}, ${resourceId("GET", url)}, ${endpointHash(url)}, ${payeeId(net, t.payTo)}, now() - interval '90 days', now())`);
  for (const h of [1, 3, 5]) {
    await db().execute(sql`
      INSERT INTO x402_l0_probes (endpoint_id, probed_at, verdict, method, dialect, http_status, has_402_challenge, accepts_valid, price_consistent, metadata_consistent)
      VALUES (${id(n)}::uuid, now() - ${h}::int * interval '1 hour', ${probe}, 'GET', 'x402v2', ${probe === "pass" ? 402 : 500}, ${probe === "pass"}, ${probe === "pass"}, true, true)`);
  }
}
async function delivered(n: number, net: Net, daysAgo: number, payTo: string = NET[net].payTo) {
  const t = { ...NET[net], payTo };
  const tx = `0x${(++seq).toString(16).padStart(64, "4")}`;
  await db().execute(sql`
    INSERT INTO x402_l1_purchases (endpoint_id, status, network, asset, pay_to, tx_hash, http_status_paid, payload_non_empty, settlement_verified, attempted_at, spent_units, amount_units, auth_nonce)
    VALUES (${id(n)}::uuid, 'settled', ${net}, ${t.asset}, ${t.payTo}, ${tx}, 200, true, true, now() - ${daysAgo}::int * interval '1 day', ${t.amount}, ${t.amount}, ${tx})`);
}

type Terms = { network: string; pay_to: string };
type Presigned = { other_network_delivery?: { note: string }; summary: string; next_action: string; recommendation: string | null; accepts: { terms_match: boolean; reason_codes: string[]; recommendation?: string }[] };
type Body = Record<string, unknown> & {
  recommendation: string | null; verified_terms: Terms | null; next_action: string;
  other_network_delivery?: { network: string; note: string };
  summary: { do: string; answer: string; next: string };
};
let caller = 0;
const fresh = () => { decisionCache.clear(); __resetCheckSellerLatencyHelpersForTests(); };
const ip = () => ({ "x-forwarded-for": `203.0.113.${(++caller % 250) + 1}` });
const boom = async (): Promise<never> => { throw new Error("read failed (test)"); };

/** 一覧の読みが落ちる。 */
const noList = (): CheckSellerDeps => ({ ...mcpDeps(), sameResourceListings: boom });
/** 決めた掲載の判定だけが落ちる。how が null なら、判定が付かない。 */
const noVerdict = (ids: number[], how: "throw" | "null" = "throw"): CheckSellerDeps => {
  const deps = mcpDeps();
  return { ...deps, decide: (async (req: Parameters<typeof decide>[0]) => (ids.map(id).includes((req as { observatoryId: string }).observatoryId) ? (how === "throw" ? boom() : null) : deps.decide(req))) as typeof decide };
};
async function check(path: string, deps: CheckSellerDeps = mcpDeps(), extra = ""): Promise<Body> {
  fresh();
  const res = await handleCheck(new Request(`https://vet402.com/api/v1/check?url=${encodeURIComponent(urlOf(path))}${extra}`, { headers: ip() }), deps, { completeUrl: true, allowEndpointPin: true });
  assert.equal(res.status, 200, await res.clone().text());
  return (await res.json()) as Body;
}
async function presign(path: string, nets: Net[], deps: CheckSellerDeps, over: { network?: string; payTo?: string } = {}): Promise<Presigned> {
  fresh();
  const accepts = nets.map((n) => ({ scheme: "exact", network: n, asset: NET[n].asset, amount: NET[n].amount, payTo: over.payTo ?? NET[n].payTo }));
  const res = await handlePresign(
    new Request("https://vet402.com/api/v1/check/presign", { method: "POST", headers: { "Content-Type": "application/json", ...ip() }, body: JSON.stringify({ challenge: { x402Version: 2, accepts }, url: urlOf(path), method: "GET", ...(over.network ? { network: over.network } : {}) }) }),
    deps,
  );
  assert.equal(res.status, 200, await res.clone().text());
  return (await res.json()) as never;
}
const ALIAS = "a1".repeat(32);
async function decision(path: string, rid = resourceId("GET", urlOf(path))!): Promise<Body> {
  const { GET } = await import("@/app/api/v1/resources/[resourceId]/decision/route");
  const res = await GET(new NextRequest(`https://vet402.com/api/v1/resources/${rid}/decision?role=payer`, { headers: ip() }), { params: Promise.resolve({ resourceId: rid }) } as never);
  assert.equal(res.status, 200, await res.clone().text());
  return (await res.json()) as Body;
}
/** 本物の DB の口で、part を含む SQL を skipFirst 回だけ通してから落とす（既定は他の出品の一覧）。落とした回数を返す。 */
async function withoutListSql<T>(run: () => Promise<T>, part = "AND id::text <> ", skipFirst = 0): Promise<{ out: T; failed: number }> {
  const target = db() as unknown as { execute: (q: unknown) => Promise<unknown> };
  const real = target.execute;
  let failed = 0;
  let seen = 0;
  const text = (q: unknown): string => ((q as { queryChunks?: unknown[] })?.queryChunks ?? []).map((c) => ((c as { value?: unknown[] })?.value ? String((c as { value: unknown[] }).value) : text(c))).join("");
  target.execute = function (this: unknown, q: unknown) {
    if (text(q).includes(part) && ++seen > skipFirst) { failed++; return Promise.reject(new Error("read failed (test)")); }
    return real.call(target, q);
  };
  try { fresh(); return { out: await run(), failed }; } finally { target.execute = real; }
}
/** 判定の語は同じ。条件は答えの掲載の網の物だけ。読めなかった事を言う。 */
function held(b: Body, ownBought: boolean, at: string) {
  assert.equal(b.recommendation, "ALLOW", `${at}: 判定の語は変えない`);
  assert.equal(b.verified_terms?.network ?? null, ownBought ? BASE : null, at);
  assert.equal(b.other_network_delivery?.network, CELO, at);
  assert.ok(b.other_network_delivery!.note.endsWith(` ${UNREAD}`), `${at}: ${b.other_network_delivery!.note}`);
  const said = JSON.stringify([b.verified_terms, b.other_network_delivery, b.summary ?? null, b.next_action ?? null]).toLowerCase();
  assert.equal(said.includes(NET[CELO].payTo), false, `${at}: ${said}`);
}

before(async () => {
  if (skip) return;
  await wipe();
  // Base の掲載に、Base（5日前）と Celo（1日前）の購入。同じ URL の Celo の掲載は BLOCK。
  await listing(1, "/bought", BASE);
  await delivered(1, BASE, 5);
  await delivered(1, CELO, 1);
  await listing(2, "/bought", CELO, "fail");
  // Base の掲載に Celo の購入だけ。
  await listing(3, "/unbought", BASE, "pass", [BASE, CELO]);
  await delivered(3, CELO, 1);
  await listing(4, "/unbought", CELO, "fail");
  // 同じ URL の Celo の掲載が ALLOW。
  await listing(5, "/allow", BASE);
  await delivered(5, BASE, 5);
  await delivered(5, CELO, 1);
  await listing(6, "/allow", CELO);
  await delivered(6, CELO, 1);
  // Celo の掲載が無い。
  await listing(7, "/alone", BASE);
  await delivered(7, BASE, 5);
  await delivered(7, CELO, 1);
  await db().execute(sql`INSERT INTO x402_resource_aliases (alias_id, resource_id) VALUES (${ALIAS}, ${resourceId("GET", urlOf("/bought"))})`);
  // 最後に買ったのは、この掲載の網。
  await listing(8, "/own-newest", BASE);
  await delivered(8, BASE, 1);
  await delivered(8, CELO, 5);
  await listing(9, "/own-newest", CELO, "fail");
});
after(async () => {
  if (!skip) await wipe();
});

const PATHS = [["/bought", 2, true], ["/unbought", 4, false]] as const;

test("check: 他の出品の一覧か、その網の掲載の判定を読めなければ、別の網の条件を出さず、そう言う", { skip }, async () => {
  for (const [path, twin, ownBought] of PATHS)
    for (const [how, deps] of [["一覧", noList], ["判定", () => noVerdict([twin])], ["判定なし", () => noVerdict([twin], "null")]] as const) {
      const at = `${path} ${how}`;
      const b = await check(path, deps());
      held(b, ownBought, at);
      assert.ok(b.summary.answer.includes(UNREAD), `${at}: ${b.summary.answer}`);
      if (!ownBought) assert.equal(b.summary.do, "ask_user", at);
      const text = urlPrefixAnswerText(b as never, urlOf(path), false);
      assert.ok(text.includes(UNREAD), text);
      fresh();
      held((await checkBatchAnswerFieldsFromSeller(deps(), urlOf(path), "GET", undefined)) as unknown as Body, ownBought, `batch ${at}`);
      fresh();
      const m = checkSellerOutput.parse(await checkSeller(deps(), { url: urlOf(path) }));
      held(m as unknown as Body, ownBought, `mcp ${at}`);
      assert.equal(JSON.stringify(safePayPlanOf(urlOf(path), m as never)).includes(NET[CELO].payTo), false, at);
    }
});

test("check: 掲載が無い・ALLOW・この掲載の網が最新・網を名指しした、は読めなかったと言わない", { skip }, async () => {
  for (const path of ["/alone", "/allow"]) {
    const b = await check(path);
    assert.deepEqual([b.recommendation, b.verified_terms!.network, b.other_network_delivery], ["ALLOW", CELO, undefined], path);
  }
  const own = await check("/own-newest", noList());
  assert.deepEqual([own.verified_terms!.network, own.other_network_delivery], [BASE, undefined]);
  for (const extra of ["&network=base", `&endpoint=${id(1)}`]) {
    const named = await check("/bought", noList(), extra);
    assert.equal(named.verified_terms!.network, BASE, extra);
    assert.doesNotMatch(named.other_network_delivery!.note, /could not read/, extra);
  }
  assert.match((await check("/bought")).other_network_delivery!.note, /vet402 answers BLOCK for this URL on Celo\. Do not pay on Celo\.$/);
});

test("check: 載せる上限より後ろの掲載も、最後に買った網の物なら判定する。読めなければそう言う", { skip }, async () => {
  const far = (deps: CheckSellerDeps): CheckSellerDeps => ({
    ...deps,
    sameResourceListings: async (rid, own) => {
      const [celo] = await alternateEndpointRowsForResourceId(rid, own);
      return [...Array.from({ length: 5 }, (_, i) => ({ ref: { ...celo!.ref, observatory_id: id(100 + i) }, network: "eip155:137" })), celo!];
    },
  });
  const b = await check("/bought", far(mcpDeps()));
  assert.equal((b.same_resource_listings as unknown[]).length, 5);
  assert.deepEqual([b.verified_terms!.network, /answers BLOCK for this URL on Celo/.test(b.other_network_delivery?.note ?? "")], [BASE, true]);
  held(await check("/bought", far(noVerdict([2]))), true, "上限の後ろ");
});

test("decision と日次の判定: 一覧の読みが落ちた時", { skip }, async () => {
  for (const [path, , ownBought] of PATHS) {
    const d = await withoutListSql(() => decision(path));
    assert.ok(d.failed > 0, "読みを落とせていない");
    held(d.out, ownBought, path);
    const j = await withoutListSql(() => buildJudgment(resourceId("GET", urlOf(path))!));
    assert.ok(j.failed > 0, "読みを落とせていない");
    const daily = j.out as unknown as Body;
    assert.deepEqual([daily.recommendation, daily.verified_terms?.network ?? null], ["ALLOW", ownBought ? BASE : null], path);
  }
});

test("decision: この掲載の網の読みが落ちた時は、条件を出さず、そう言う", { skip }, async () => {
  // 1 回目は判定する掲載を引く読み、2 回目がその網の読み。
  const d = await withoutListSql(() => decision("/bought"), "LIMIT 50", 1);
  assert.ok(d.failed > 0, "読みを落とせていない");
  assert.deepEqual([d.out.recommendation, d.out.verified_terms], ["ALLOW", null]);
  assert.match(d.out.other_network_delivery!.note, /^vet402 could not read the network of this listing\./);
  assert.ok(d.out.other_network_delivery!.note.endsWith(UNREAD));
});

test("decision: 別名の resource_id で聞いても、その網の掲載の判定が付く", { skip }, async () => {
  fresh();
  const [plain, alias] = [await decision("/bought"), (fresh(), await decision("/bought", ALIAS))];
  assert.match(plain.other_network_delivery!.note, /vet402 answers BLOCK for this URL on Celo/);
  assert.deepEqual([alias.verified_terms, alias.other_network_delivery], [plain.verified_terms, plain.other_network_delivery]);
});

test("twinOfDecision: この掲載の網・一覧・判定のどれが落ちても、無いとは答えない", { skip }, async () => {
  fresh();
  const rid = resourceId("GET", urlOf("/bought"))!;
  const result = (await decide({ role: "payer", observatoryId: id(1), operatorBlacklist: false, skipScore: true } as Parameters<typeof decide>[0]))!;
  const own = async () => BASE;
  const twin = { network: CELO, recommendation: "UNREAD" };
  const real = alternateEndpointRowsForResourceId;
  assert.deepEqual(await twinOfDecision(rid, result, boom), { own: null, twin });
  assert.deepEqual(await twinOfDecision(rid, result, own, {}, decide, boom), { own: BASE, twin });
  assert.deepEqual(await twinOfDecision(rid, result, own, {}, boom as never), { own: BASE, twin });
  assert.deepEqual(await twinOfDecision(rid, result, own, {}, (async () => null) as never), { own: BASE, twin });
  // 1 つが落ちても、読めた BLOCK が勝つ。
  const two = async (r: string, o: string) => { const [a] = await real(r, o); return [{ ...a!, ref: { ...a!.ref, observatory_id: id(99) } }, a!]; };
  const partly = (async (req: { observatoryId: string }) => (req.observatoryId === id(99) ? boom() : decide(req as never))) as never;
  assert.deepEqual(await twinOfDecision(rid, result, own, {}, partly, two), { own: BASE, twin: { network: CELO, recommendation: "BLOCK" } });
  assert.equal(await twinOfDecision(rid, result, own, {}, decide, async () => []), null, "読めて 0 件なら、無い");
  assert.equal(await twinOfDecision(rid, result, async () => CELO, {}, boom as never, boom), null, "最後に買った網の掲載なら、読まない");
});

test("scopeToNetwork: この掲載の網も読めなければ、条件は null で、そう言う", { skip }, async () => {
  const { scopeToNetwork } = await import("@/lib/decision/network-terms");
  const result = (await decide({ role: "payer", observatoryId: id(1), operatorBlacklist: false, skipScore: true } as Parameters<typeof decide>[0]))!;
  const s = scopeToNetwork(result, null, { network: CELO, recommendation: "UNREAD" });
  assert.equal(s.terms, null);
  assert.match(s.other!.note, /^vet402 could not read the network of this listing\. Its last delivered purchase was on Celo on \d{4}-\d{2}-\d{2}\. vet402 could not read its verdict/);
  assert.equal(scopeToNetwork(result, null).terms, result.verified_terms);
});

test("presign（網の指定なし）: その網の判定を読めなければ、その網の offer を合うと言わず、そう言う", { skip }, async () => {
  for (const [path, twin, ownBought] of PATHS) {
    // 同じ URL の他の出品の判定も、check?network=celo も落ちる。
    const one = await presign(path, [CELO], noVerdict([twin]));
    assert.deepEqual([one.accepts[0]!.terms_match, one.recommendation], [false, "WARN"], path);
    for (const text of [one.summary, one.next_action]) assert.ok(text.endsWith(UNREAD), `${path}: ${text}`);
    assert.doesNotMatch(JSON.stringify([one.summary, one.next_action]), /matches the record|Pay only/, path);
    const two = await presign(path, [CELO, BASE], noVerdict([twin]));
    assert.deepEqual([two.accepts.map((a) => a.terms_match), two.recommendation], [[false, ownBought], ownBought ? "ALLOW" : "WARN"], path);
    for (const text of [two.summary, two.next_action]) assert.ok(text.includes(UNREAD), `${path}: ${text}`);
    if (ownBought) assert.match(two.summary, /use accepts\[1\] on Base/);
    // 一覧だけが落ちても、check?network=celo が読めればその判定。
    const read = await presign(path, [CELO], noList());
    assert.deepEqual([read.accepts[0]!.recommendation, read.next_action], ["BLOCK", "vet402 answers BLOCK for this URL on Celo. Do not pay that offer."], path);
  }
});

test("presign: 一覧だけが落ちて check?network= で BLOCK と読めたら、note もその語に直す", { skip }, async () => {
  assert.ok((await check("/bought", noList())).other_network_delivery!.note.endsWith(UNREAD), "check の側は読めていない");
  const { note } = (await presign("/bought", [CELO], noList())).other_network_delivery!;
  assert.match(note, / vet402 answers BLOCK for this URL on Celo\. Do not pay on Celo\.$/);
  assert.doesNotMatch(note, /could not read/);
  // 読み直せない時は、そのまま。
  assert.ok((await presign("/bought", [CELO], noVerdict([2]))).other_network_delivery!.note.endsWith(UNREAD));
});

test("presign: 一覧だけが落ちて check?network= で ALLOW と読めたら、note から読めなかったの文を外す", { skip }, async () => {
  assert.ok((await check("/allow", noList())).other_network_delivery!.note.endsWith(UNREAD), "check の側は読めていない");
  const b = await presign("/allow", [CELO], noList());
  assert.deepEqual([b.accepts[0]!.terms_match, b.recommendation], [true, "ALLOW"]);
  assert.match(b.other_network_delivery!.note, /A newer one was on Celo on \d{4}-\d{2}-\d{2}\.$/);
});

test("presign: 一覧の判定は ALLOW でも check?network= が落ちれば合うと言わない。関係の無い問いには足さない", { skip }, async () => {
  // 最後に買ったのは Base。Celo は買った事があり、Celo の掲載の読みだけが落ちる。
  const b = await presign("/own-newest", [CELO], noVerdict([9]));
  assert.deepEqual([b.accepts[0]!.terms_match, b.recommendation], [false, "WARN"]);
  assert.ok(b.summary.endsWith(UNREAD), b.summary);
  const stranger = await presign("/bought", [CELO], noVerdict([2]), { payTo: `0x${"9".repeat(40)}` });
  assert.match(stranger.next_action, /^Do not pay/);
  assert.equal(stranger.next_action.includes(UNREAD), false, "もう払わないと言う offer に、聞けば払えるとは足さない");
  for (const x of [await presign("/own-newest", [BASE], noVerdict([9])), await presign("/bought", [CELO, BASE], noVerdict([2]), { network: BASE })])
    assert.equal(JSON.stringify([x.summary, x.next_action]).includes("could not read its verdict"), false);
});

test("承認の頁: 回数と日付に網を言う", { skip }, async () => {
  fresh();
  const r = await loadApprovalVet402Record(db(), urlOf("/bought"), "GET");
  assert.deepEqual([r!.delivered, r!.last_delivered_on], [2, "Celo"]);
  const page = readFileSync("src/app/approve/[id]/page.tsx", "utf8");
  assert.match(page, /Delivered: \{vet402Record\.delivered\} across networks/);
  assert.match(page, /last_delivered_on \? ` on \$\{vet402Record\.last_delivered_on\}`/);
});
