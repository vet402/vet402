import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { DECISION_CACHE_TTL_MS } from "@/lib/decision/cache";
import {
  DISCOVER_CACHE_MAX_ENTRY_BYTES,
  DISCOVER_CACHE_MAX_PAYTOS,
  DISCOVER_CACHE_TTL_MS,
  discoverRefundPayTosCache,
  discoverRefundPayTosCacheKey,
  freezePayTosForDiscoverCache,
  getCachedDiscoverRefundPayTos,
  invalidateDiscoverRefundPayTosCache,
  setCachedDiscoverRefundPayTos,
  __resetDiscoverRefundPayTosCacheForTests,
} from "@/lib/sellers/discover-cache";
import { discoverSellerRefundPayTos } from "@/lib/sellers/refund-reader";

afterEach(() => {
  __resetDiscoverRefundPayTosCacheForTests();
});

test("discover cache TTL は decision cache と同じ 5 分", () => {
  assert.equal(DISCOVER_CACHE_TTL_MS, DECISION_CACHE_TTL_MS);
});

test("freezePayTosForDiscoverCache は JSON 往復で同じ配列になる", () => {
  const src = ["0xabc", "0xdef"];
  const frozen = freezePayTosForDiscoverCache(src);
  assert.notEqual(frozen, src);
  assert.deepEqual(frozen, src);
  src.push("0x999");
  assert.deepEqual(frozen, ["0xabc", "0xdef"]);
});

test("キャッシュヒット: DB は 1 回だけ", async () => {
  const pay = "0xcccccccccccccccccccccccccccccccccccccccc";
  let calls = 0;
  const db = {
    execute: async () => {
      calls++;
      return { rows: [{ pay_to: pay }] };
    },
  } as never;
  const host = "hit.example";
  const a = await discoverSellerRefundPayTos(db, host);
  const b = await discoverSellerRefundPayTos(db, host);
  assert.deepEqual(a, [pay]);
  assert.deepEqual(b, a);
  assert.equal(calls, 1);
});

test("キャッシュあり・なしで同じ結果（判定の中身を変えない）", async () => {
  const payA = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const payB = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
  const rows = [{ pay_to: payA }, { pay_to: payB }];
  const dbUncached = {
    execute: async () => ({ rows }),
  } as never;
  const host = "parity.example";
  const uncached = await discoverSellerRefundPayTos(dbUncached, host, { skipCache: true });
  let calls = 0;
  const dbCached = {
    execute: async () => {
      calls++;
      return { rows };
    },
  } as never;
  __resetDiscoverRefundPayTosCacheForTests();
  const withCache = await discoverSellerRefundPayTos(dbCached, host);
  const withCacheAgain = await discoverSellerRefundPayTos(dbCached, host);
  assert.deepEqual([...withCache].sort(), [...uncached].sort());
  assert.deepEqual(withCacheAgain, withCache);
  assert.equal(calls, 1);
});

test("TTL 切れ後は DB を読み直す", async () => {
  const pay = "0xdddddddddddddddddddddddddddddddddddddddd";
  let calls = 0;
  const db = {
    execute: async () => {
      calls++;
      return { rows: [{ pay_to: pay }] };
    },
  } as never;
  const host = "ttl.example";
  const t0 = 1_700_000_000_000;
  setCachedDiscoverRefundPayTos(host, [pay], t0);
  discoverRefundPayTosCache.set(discoverRefundPayTosCacheKey(host), {
    payTos: [pay],
    expiresAt: t0 + 1,
  });
  assert.deepEqual(getCachedDiscoverRefundPayTos(host, t0 + 2), undefined);
  const out = await discoverSellerRefundPayTos(db, host);
  assert.deepEqual(out, [pay]);
  assert.equal(calls, 1);
});

test("巨大 host は返すがキャッシュしない", async () => {
  const many = Array.from(
    { length: DISCOVER_CACHE_MAX_PAYTOS + 1 },
    (_, i) => `0x${String(i).padStart(40, "0")}`,
  );
  let calls = 0;
  const db = {
    execute: async () => {
      calls++;
      return { rows: many.map((pay_to) => ({ pay_to })) };
    },
  } as never;
  const host = "huge.example";
  const first = await discoverSellerRefundPayTos(db, host);
  const second = await discoverSellerRefundPayTos(db, host);
  assert.equal(first.length, many.length);
  assert.deepEqual(second, first);
  assert.equal(calls, 2, "上限超えは載せない");
  assert.equal(discoverRefundPayTosCache.get(discoverRefundPayTosCacheKey(host)), undefined);
});

test("invalidateDiscoverRefundPayTosCache(host) はその host だけ", () => {
  setCachedDiscoverRefundPayTos("a.example", ["0x1"]);
  setCachedDiscoverRefundPayTos("b.example", ["0x2"]);
  invalidateDiscoverRefundPayTosCache("a.example");
  assert.equal(getCachedDiscoverRefundPayTos("a.example"), undefined);
  assert.deepEqual(getCachedDiscoverRefundPayTos("b.example"), ["0x2"]);
});

test("miss 後に載せた値は JSON 往復と同じ", () => {
  const payTos = ["0x1111111111111111111111111111111111111111"];
  setCachedDiscoverRefundPayTos("json.example", payTos);
  const got = getCachedDiscoverRefundPayTos("json.example");
  assert.deepEqual(got, payTos);
  payTos[0] = "0x9999999999999999999999999999999999999999";
  assert.deepEqual(getCachedDiscoverRefundPayTos("json.example"), [
    "0x1111111111111111111111111111111111111111",
  ]);
});
test("本数の上限内でも 1 エントリの大きさが上限を超えたら載せない", () => {
  const long = Array.from({ length: 200 }, (_, i) => `0x${String(i).padStart(98, "0")}`);
  assert.ok(long.length <= DISCOVER_CACHE_MAX_PAYTOS);
  assert.ok(Buffer.byteLength(JSON.stringify(long), "utf8") > DISCOVER_CACHE_MAX_ENTRY_BYTES);
  setCachedDiscoverRefundPayTos("bytes.example", long);
  assert.equal(getCachedDiscoverRefundPayTos("bytes.example"), undefined);
});
