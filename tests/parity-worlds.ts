// ============================================================
// D2 S0（2026-12-10）: 入口の間の一致を試す「世界」（設計書 §4.1 W1〜W10）。
// 1 つの世界 = 出品の行（x402_endpoints）とプローブ・購入の記録と、入口に投げる問いの組。
//   - pureVerdicts(): DB なしで seller-facts の組み立て → buildDecision → judge を通す（tests/parity-mutants.test.ts）
//   - seedWorld():    同じ世界を試験 DB に入れる（tests/parity-answer.pg.test.ts）
// 時刻は呼び手が渡す now からの相対だけで作る（固定日付と Date.now を混ぜない）。
// ============================================================
import { assembleSellerFacts, l0UnverifiedCauseOf, l1NotCountedOf, l1TimelineOf, rowViewOf, type ProbeInput, type PurchaseInput, type SellerRowView } from "@/lib/decision/seller-facts";
import { buildDecision, type DecisionResult } from "@/lib/decision/decide";
import { canonicalUrl, endpointHash, resourceId } from "@/lib/ids/canonical";

export type ProbeSpec = { daysAgo: number; verdict: "pass" | "fail"; failReason?: string | null; http?: number | null };
export type PurchaseKind = "delivered" | "paid500" | "seller_paid500";
export type PurchaseSpec = { daysAgo: number; kind: PurchaseKind };

export type ListingSpec = {
  key: string;
  url: string;
  method: "GET" | "POST";
  source: string;
  network: string | null;
  payTo: string | null;
  status: "active" | "delisted";
  firstSeenDaysAgo: number;
  lastSeenDaysAgo: number;
  probes: ProbeSpec[];
  purchases: PurchaseSpec[];
  /** W8: 決め手を id に落とすための固定 id（無ければ DB が作る）。 */
  id?: string;
  /** DB だけで入れる（純関数の世界には同じ形が作れない組）。 */
  dbOnly?: boolean;
  /** 純関数だけで見る（DB の世界では売り手の側の分類が作れない組）。 */
  pureOnly?: boolean;
};

export type QuerySpec = { label: string; url: string; method?: "GET" | "POST" };

export type World = {
  id: `W${number}`;
  title: string;
  listings: ListingSpec[];
  queries: QuerySpec[];
  /** W3: 別名の表の行（生の URL の resource_id → 正規の resource_id）。 */
  aliasRawUrls?: { raw: string; method: "GET" | "POST" }[];
  /** W9: 2 回目の問いの前に last_seen を入れ替える。 */
  resyncSwap?: [string, string];
};

const BASE = "eip155:8453";
const SOLANA = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
const PAY_BASE = "0x" + "b".repeat(40);
const PAY_SOL = "So1anaPayee1111111111111111111111111111111";

const passP = (d: number): ProbeSpec => ({ daysAgo: d, verdict: "pass", http: 402 });
const failP = (d: number, failReason: string | null, http: number | null = 200): ProbeSpec => ({ daysAgo: d, verdict: "fail", failReason, http });

export const WORLDS: World[] = [
  {
    id: "W1",
    title: "nansen の写し: 同じ (URL, POST) に Base x402・MPP・Solana の 3 つ",
    listings: [
      { key: "base", url: "https://w1.parity.test/api/v1/categories", method: "POST", source: "cdp_bazaar", network: BASE, payTo: PAY_BASE, status: "active", firstSeenDaysAgo: 118, lastSeenDaysAgo: 3, probes: [failP(0.2, "no_402", 404), failP(1.2, "no_402", 404)], purchases: [] },
      { key: "mpp", url: "https://w1.parity.test/api/v1/categories", method: "POST", source: "mpp_directory", network: null, payTo: null, status: "active", firstSeenDaysAgo: 84, lastSeenDaysAgo: 2, probes: [failP(0.3, "no_mpp_challenge", 402), failP(1.3, "no_mpp_challenge", 402)], purchases: [] },
      { key: "sol", url: "https://w1.parity.test/api/v1/categories", method: "POST", source: "payai_discovery", network: SOLANA, payTo: PAY_SOL, status: "active", firstSeenDaysAgo: 15, lastSeenDaysAgo: 0.1, probes: [passP(0.1), passP(1.1)], purchases: [] },
    ],
    queries: [
      { label: "method なし", url: "https://w1.parity.test/api/v1/categories" },
      { label: "POST", url: "https://w1.parity.test/api/v1/categories", method: "POST" },
      { label: "GET", url: "https://w1.parity.test/api/v1/categories", method: "GET" },
    ],
  },
  {
    id: "W2",
    title: "GET/POST: 同じ URL に GET と POST。POST の方が古く載り、新しく見えた",
    listings: [
      { key: "get", url: "https://w2.parity.test/search", method: "GET", source: "cdp_bazaar", network: BASE, payTo: PAY_BASE, status: "active", firstSeenDaysAgo: 20, lastSeenDaysAgo: 5, probes: [passP(0.2), passP(1.2)], purchases: [{ daysAgo: 2, kind: "delivered" }] },
      { key: "post", url: "https://w2.parity.test/search", method: "POST", source: "payai_discovery", network: BASE, payTo: PAY_BASE, status: "active", firstSeenDaysAgo: 60, lastSeenDaysAgo: 0.1, probes: [failP(0.3, "no_402", 405), failP(1.3, "no_402", 405)], purchases: [] },
    ],
    queries: [
      { label: "method なし", url: "https://w2.parity.test/search" },
      { label: "GET", url: "https://w2.parity.test/search", method: "GET" },
      { label: "POST", url: "https://w2.parity.test/search", method: "POST" },
    ],
  },
  {
    id: "W3",
    title: "別名だけ: 正規の id で掲載し、末尾スラッシュ・ホストの大文字・:443 の生の形で問う",
    listings: [
      { key: "canon", url: "https://w3.parity.test/v1/quote", method: "GET", source: "cdp_bazaar", network: BASE, payTo: PAY_BASE, status: "active", firstSeenDaysAgo: 30, lastSeenDaysAgo: 1, probes: [passP(0.2), passP(1.2)], purchases: [{ daysAgo: 3, kind: "delivered" }] },
    ],
    aliasRawUrls: [
      { raw: "https://W3.PARITY.TEST:443/v1/quote/", method: "GET" },
    ],
    queries: [
      { label: "正規形", url: "https://w3.parity.test/v1/quote" },
      { label: "生の形", url: "https://W3.PARITY.TEST:443/v1/quote/" },
      { label: "生の形・GET", url: "https://W3.PARITY.TEST:443/v1/quote/", method: "GET" },
    ],
  },
  {
    id: "W4",
    title: "規則2: クエリ無しで掲載し ?address=0x… で問う。同じ狭さの候補が 2 つ",
    listings: [
      { key: "a", url: "https://w4.parity.test/balance", method: "GET", source: "cdp_bazaar", network: BASE, payTo: PAY_BASE, status: "active", firstSeenDaysAgo: 40, lastSeenDaysAgo: 1, probes: [passP(0.2), passP(1.2)], purchases: [] },
      { key: "b", url: "https://w4.parity.test/balance", method: "GET", source: "payai_discovery", network: SOLANA, payTo: PAY_SOL, status: "active", firstSeenDaysAgo: 10, lastSeenDaysAgo: 0.1, probes: [failP(0.3, "price_mismatch", 402), failP(1.3, "price_mismatch", 402)], purchases: [] },
    ],
    queries: [
      { label: "クエリ付き", url: "https://w4.parity.test/balance?address=0x1111111111111111111111111111111111111111" },
      { label: "クエリ付き・GET", url: "https://w4.parity.test/balance?address=0x1111111111111111111111111111111111111111", method: "GET" },
    ],
  },
  {
    id: "W5",
    title: "古い行: fail_reason が NULL のプローブが 2 連続",
    listings: [
      { key: "old", url: "https://w5.parity.test/legacy", method: "GET", source: "cdp_bazaar", network: BASE, payTo: PAY_BASE, status: "active", firstSeenDaysAgo: 200, lastSeenDaysAgo: 1, probes: [failP(0.2, null, null), failP(1.2, null, null)], purchases: [] },
    ],
    queries: [{ label: "method なし", url: "https://w5.parity.test/legacy" }],
  },
  {
    id: "W6",
    title: "混ざった落ち方: 最新 price_mismatch、その前 no_402",
    listings: [
      { key: "mixed", url: "https://w6.parity.test/economy-news-fr", method: "GET", source: "cdp_bazaar", network: BASE, payTo: PAY_BASE, status: "active", firstSeenDaysAgo: 50, lastSeenDaysAgo: 1, probes: [failP(0.2, "price_mismatch", 402), failP(1.2, "no_402", 500)], purchases: [] },
    ],
    queries: [{ label: "method なし", url: "https://w6.parity.test/economy-news-fr" }],
  },
  {
    id: "W7",
    title: "L1 の組み合わせ: [l1_delivered, l1_paid_not_delivered]・[l1_stale, l1_latest_failed]・[l1_stale] だけ（telnyx）",
    listings: [
      { key: "delivered_then_paid500", url: "https://w7.parity.test/a", method: "GET", source: "cdp_bazaar", network: BASE, payTo: PAY_BASE, status: "active", firstSeenDaysAgo: 60, lastSeenDaysAgo: 1, probes: [passP(0.2), passP(1.2)], purchases: [{ daysAgo: 5, kind: "delivered" }, { daysAgo: 1, kind: "paid500" }] },
      { key: "stale_latest_failed", url: "https://w7.parity.test/b", method: "GET", source: "cdp_bazaar", network: BASE, payTo: PAY_BASE, status: "active", firstSeenDaysAgo: 90, lastSeenDaysAgo: 1, probes: [passP(0.2), passP(1.2)], purchases: [{ daysAgo: 40, kind: "delivered" }, { daysAgo: 2, kind: "seller_paid500" }], pureOnly: true },
      { key: "stale_only", url: "https://w7.parity.test/c", method: "GET", source: "cdp_bazaar", network: BASE, payTo: PAY_BASE, status: "active", firstSeenDaysAgo: 90, lastSeenDaysAgo: 1, probes: [passP(0.2), passP(1.2)], purchases: [{ daysAgo: 45, kind: "delivered" }] },
    ],
    queries: [
      { label: "a", url: "https://w7.parity.test/a" },
      { label: "c", url: "https://w7.parity.test/c" },
    ],
  },
  {
    id: "W8",
    title: "取り下げと同時刻: delisted と active の兄弟。first_seen が同じで id で決まる",
    listings: [
      { key: "delisted", id: "00000000-0000-4000-8000-000000000801", url: "https://w8.parity.test/feed", method: "GET", source: "cdp_bazaar", network: BASE, payTo: PAY_BASE, status: "delisted", firstSeenDaysAgo: 30, lastSeenDaysAgo: 9, probes: [failP(0.2, "dns", null), failP(1.2, "dns", null)], purchases: [] },
      { key: "active_b", id: "00000000-0000-4000-8000-000000000803", url: "https://w8.parity.test/feed", method: "GET", source: "payai_discovery", network: BASE, payTo: PAY_BASE, status: "active", firstSeenDaysAgo: 30, lastSeenDaysAgo: 0.5, probes: [passP(0.2), passP(1.2)], purchases: [] },
      { key: "active_a", id: "00000000-0000-4000-8000-000000000802", url: "https://w8.parity.test/feed", method: "GET", source: "x402scan_resources", network: SOLANA, payTo: PAY_SOL, status: "active", firstSeenDaysAgo: 30, lastSeenDaysAgo: 0.1, probes: [failP(0.3, "timeout", null), failP(1.3, "timeout", null)], purchases: [] },
    ],
    queries: [{ label: "method なし", url: "https://w8.parity.test/feed" }],
  },
  {
    id: "W9",
    title: "同期の入れ替わり: W1 と同じ組で last_seen を入れ替える同期を挟んで 2 回問う",
    listings: [
      { key: "base", url: "https://w9.parity.test/api/v1/categories", method: "POST", source: "cdp_bazaar", network: BASE, payTo: PAY_BASE, status: "active", firstSeenDaysAgo: 118, lastSeenDaysAgo: 3, probes: [failP(0.2, "no_402", 404), failP(1.2, "no_402", 404)], purchases: [] },
      { key: "sol", url: "https://w9.parity.test/api/v1/categories", method: "POST", source: "payai_discovery", network: SOLANA, payTo: PAY_SOL, status: "active", firstSeenDaysAgo: 15, lastSeenDaysAgo: 0.1, probes: [passP(0.1), passP(1.1)], purchases: [] },
    ],
    queries: [
      { label: "method なし", url: "https://w9.parity.test/api/v1/categories" },
      { label: "POST", url: "https://w9.parity.test/api/v1/categories", method: "POST" },
    ],
    resyncSwap: ["base", "sol"],
  },
  {
    id: "W10",
    title: "記録なし: 知っているホストの、載っていない URL",
    listings: [
      { key: "known", url: "https://w10.parity.test/listed", method: "GET", source: "cdp_bazaar", network: BASE, payTo: PAY_BASE, status: "active", firstSeenDaysAgo: 10, lastSeenDaysAgo: 1, probes: [passP(0.2), passP(1.2)], purchases: [] },
    ],
    queries: [{ label: "載っていない", url: "https://w10.parity.test/not-listed" }],
  },
];

export function worldById(id: string): World {
  const w = WORLDS.find((x) => x.id === id);
  if (!w) throw new Error(`no world ${id}`);
  return w;
}

// ---------------- 純関数の世界（DB なし） ----------------

const iso = (now: Date, d: number) => new Date(now.getTime() - d * 86_400_000).toISOString();

function probeInput(now: Date, p: ProbeSpec): ProbeInput {
  return { probedAt: iso(now, p.daysAgo), verdict: p.verdict, dialect: p.verdict === "pass" ? "v2" : null, failReason: p.verdict === "fail" ? p.failReason ?? null : null, priceAmount: "declared", priceAsset: null, payTo: "declared" };
}

let txSeq = 0;
function purchaseInput(now: Date, p: PurchaseSpec, network: string | null): PurchaseInput {
  const base: PurchaseInput = {
    attemptedAt: iso(now, p.daysAgo),
    status: "settled",
    latencyMs: 300,
    httpStatusPaid: 200,
    payloadNonEmpty: true,
    l2Schema: "no_declaration",
    txHash: `0x${(++txSeq).toString(16).padStart(64, "0")}`,
    network,
    requestMeta: {},
  } as PurchaseInput;
  if (p.kind === "delivered") return base;
  const failed = { ...base, httpStatusPaid: 500 } as PurchaseInput;
  if (p.kind === "paid500") return failed;
  // /sellers が売り手の側（確定）に置いた行（本番は readRecordSides の分類が sellerView に載る）。
  const v = rowViewOf(failed, { method: "GET", declaredSchema: null }, now.getTime());
  const view: SellerRowView = { ...v, bucket: "seller", modeKey: "server_error_paid", held: null };
  return { ...failed, sellerView: view } as PurchaseInput;
}

export type PureVerdict = { world: string; key: string; built: DecisionResult };

/** 本番（decide.ts）と同じ材料の組み立てで、世界の各出品を判定する。 */
export function pureVerdicts(world: World, now: Date): PureVerdict[] {
  const out: PureVerdict[] = [];
  for (const l of world.listings) {
    if (l.dbOnly) continue;
    const all = l.purchases.map((p) => purchaseInput(now, p, l.network)).sort((a, b) => (a.attemptedAt < b.attemptedAt ? 1 : -1));
    const windowStart = iso(now, 30);
    const purchases = all.filter((p) => p.attemptedAt >= windowStart);
    const delivered = all.filter((p) => p.httpStatusPaid === 200 && p.payloadNonEmpty);
    const input = {
      probes: l.probes.map((p) => probeInput(now, p)).sort((a, b) => (a.probedAt < b.probedAt ? 1 : -1)),
      purchases,
      settlements30d: { raw: 0, real: 0, test: 0, uniquePayersReal: 0 },
      payees: l.payTo && l.network ? [`${l.network}:${l.payTo}`] : [],
      declaredSchema: null,
      method: l.method,
      declaredInput: null,
      lastAttemptAt: all[0]?.attemptedAt ?? null,
      lastSignedAttemptAt: all[0]?.attemptedAt ?? null,
      lastDeliveredAt: delivered[0]?.attemptedAt ?? null,
    };
    const facts = assembleSellerFacts(input);
    const built = buildDecision({
      role: "payer",
      subject: { type: "resource", id: null, endpoint_id: l.key, observatory_id: l.id ?? `00000000-0000-4000-8000-${(out.length + 1).toString().padStart(12, "0")}`, canonical_url: canonicalUrl(l.url)!.url, method: l.method },
      facts,
      options: {
        now,
        l1NotCounted: l1NotCountedOf(input, now.getTime()),
        l0UnverifiedCause: l0UnverifiedCauseOf(input.probes),
        l1Timeline: l1TimelineOf(input, now.getTime()),
      },
      score: null,
      registry: { status: "off", tx_hash: null },
      now,
    });
    out.push({ world: world.id, key: l.key, built });
  }
  return out;
}

// ---------------- DB の世界 ----------------

/** 試験 DB に世界を入れる。戻り値は key → x402_endpoints.id。 */
export async function seedWorld(world: World, now: Date): Promise<Record<string, string>> {
  const { getDb } = await import("@/lib/db/client");
  const schema = await import("@/lib/db/schema");
  const { resourceIdAliases } = await import("@/lib/ids/canonical");
  const db = getDb()!;
  const ids: Record<string, string> = {};
  for (const l of world.listings) {
    if (l.pureOnly) continue;
    const c = canonicalUrl(l.url)!;
    const u = new URL(c.url);
    const [ep] = await db
      .insert(schema.x402Endpoints)
      .values({
        ...(l.id ? { id: l.id } : {}),
        resourceKey: `${u.host}${u.pathname}`.toLowerCase(),
        resourceUrl: l.url,
        source: l.source,
        method: l.method,
        network: l.network,
        payTo: l.payTo,
        priceAmount: "10000",
        status: l.status,
        canonicalUrl: c.url,
        resourceId: resourceId(l.method, c.url),
        endpointHash: endpointHash(c.url),
        payeeId: l.network && l.payTo ? `${l.network}:${l.payTo.toLowerCase()}` : null,
        firstSeenAt: new Date(now.getTime() - l.firstSeenDaysAgo * 86_400_000),
        lastSeenAt: new Date(now.getTime() - l.lastSeenDaysAgo * 86_400_000),
      })
      .returning();
    ids[l.key] = ep.id;
    for (const p of l.probes) {
      await db.insert(schema.x402L0Probes).values({
        endpointId: ep.id,
        probedAt: new Date(now.getTime() - p.daysAgo * 86_400_000),
        method: l.method,
        verdict: p.verdict,
        dialect: p.verdict === "pass" ? "v2" : null,
        httpStatus: p.http ?? null,
        failReason: p.verdict === "fail" ? p.failReason ?? null : null,
        rawResponseMeta: { bodyBytes: 100 },
      });
    }
    for (const p of l.purchases) {
      const tx = `0x${(++txSeq).toString(16).padStart(64, "0")}`;
      await db.insert(schema.x402L1Purchases).values({
        endpointId: ep.id,
        status: "settled",
        httpStatusPaid: p.kind === "delivered" ? 200 : 500,
        payloadNonEmpty: p.kind === "delivered",
        txHash: tx,
        attemptedAt: new Date(now.getTime() - p.daysAgo * 86_400_000),
        network: l.network,
        asset: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
        payTo: l.payTo,
        amountUnits: "10000",
        spentUnits: "10000",
        latencyMs: 300,
        l2Schema: "no_declaration",
      });
    }
  }
  // W3: catalog-sync と同じく、掲載の URL の書き方の揺れ（resourceIdAliases）→ 正規の resource_id を別名の表に入れる。
  if (world.aliasRawUrls) {
    for (const l of world.listings) {
      if (l.pureOnly) continue;
      const target = resourceId(l.method, l.url);
      for (const alias of resourceIdAliases(l.method, l.url)) {
        await db.insert(schema.x402ResourceAliases).values({ aliasId: alias, resourceId: target }).onConflictDoNothing();
      }
    }
  }
  return ids;
}
