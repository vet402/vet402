// env -u DATABASE_URL ./node_modules/.bin/tsx --test tests/protect-p32-flag-off-find-rank.test.ts
// Flag-off find ranking must keep the frozen review-counterexample order (P3-2 / review high-1).
import { test } from "node:test";
import assert from "node:assert/strict";
import type { FindListing } from "@/lib/find/reads";
import { rankFindAlternatives } from "@/lib/find/rank";
import { protectFindRankingForListings } from "@/lib/protect/request-evidence";

function listing(
  partial: Partial<FindListing> & Pick<FindListing, "url" | "resourceKey" | "delivered30d" | "paidAttempts30d">,
): FindListing {
  return {
    observatoryId: partial.observatoryId ?? "1",
    description: partial.description ?? null,
    priceAsset: null, priceAmount: partial.priceAmount ?? null,
    network: partial.network ?? "eip155:8453",
    lastAttemptAt: partial.lastAttemptAt ?? "2026-11-01T12:00:00.000Z",
    ...partial,
  };
}

/** Review high-1: equal relevance and Wilson, A has more deliveries and a newer test. */
function reviewPool(): FindListing[] {
  return [
    listing({
      url: "https://a.example/weather",
      resourceKey: "a.example/weather",
      delivered30d: 80,
      paidAttempts30d: 100,
      lastAttemptAt: "2026-12-19T00:00:00.000Z",
      observatoryId: "a",
    }),
    listing({
      url: "https://b.example/weather",
      resourceKey: "b.example/weather",
      delivered30d: 80,
      paidAttempts30d: 100,
      lastAttemptAt: "2026-11-20T00:00:00.000Z",
      observatoryId: "b",
    }),
  ];
}

// P3-2 の PR 範囲の見張り。main 入り後は rank.ts の以後の変更を落とすので外した（2026-12-21）
// 削除: P3-2 flags off: find rank.ts is unchanged from origin/main（origin/main 完全一致のみ）
// P3-2 の PR 範囲の見張り。main 入り後は rank.ts の以後の変更を落とすので外した（2026-12-21）
// 削除: P3-2 flags off: existing find rank tests are unchanged from origin/main（origin/main 完全一致のみ）

test("P3-2 flags off: protectFindRankingForListings returns null", async () => {
  const prevBlend = process.env.PROTECT_RANKING_BLEND_ENABLED;
  const prevTerms = process.env.PROTECT_AGREED_TERMS_ENABLED;
  delete process.env.PROTECT_RANKING_BLEND_ENABLED;
  delete process.env.PROTECT_AGREED_TERMS_ENABLED;
  try {
    const ranking = await protectFindRankingForListings(reviewPool());
    assert.equal(ranking, null);
  } finally {
    if (prevBlend === undefined) delete process.env.PROTECT_RANKING_BLEND_ENABLED;
    else process.env.PROTECT_RANKING_BLEND_ENABLED = prevBlend;
    if (prevTerms === undefined) delete process.env.PROTECT_AGREED_TERMS_ENABLED;
    else process.env.PROTECT_AGREED_TERMS_ENABLED = prevTerms;
  }
});

// origin/main の git show 比較をやめ、2026-12-21 時点の origin/main 出力を固定値で断言する。
test("P3-2 flags off: rankFindAlternatives matches origin/main on the review counterexample", () => {
  const pool = reviewPool();
  const ours = rankFindAlternatives(pool, null, 3, null, null);
  assert.deepEqual(
    ours.alternatives.map((s) => s.url),
    ["https://a.example/weather", "https://b.example/weather"],
  );
});

test("flag on: equal Protect bounds still prefer protect_supported before delivery count", () => {
  const pool = reviewPool();
  const blended = rankFindAlternatives(pool, null, 3, null, {
    enabled: true,
    lowerBoundFor: () => 0.8,
    protectSupportedFor: (s) => s.url.includes("b.example"),
  });
  assert.deepEqual(
    blended.alternatives.map((s) => s.url),
    ["https://b.example/weather", "https://a.example/weather"],
  );
});
