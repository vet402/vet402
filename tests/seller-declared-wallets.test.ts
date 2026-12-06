// 売り手が自分の財布だと申告した組の一覧と、backfill が test / measurement を残すこと。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  SELLER_DECLARED_WALLETS,
  isSellerDeclaredPair,
  nextSellerDeclaredWashFlag,
} from "@/lib/settlements/seller-declared-wallets";
import { reclassifySellerDeclaredWallets } from "@/lib/settlements/reclassify-seller-declared";
import { CENSUS_DEFINITION } from "@/lib/settlements/census";

const ROOT = process.cwd();
const FMF_WALLET = "eip155:8453:0xd6cd400d93f01d97f737a85e16867c2aeb1003e5";
const FMF_PAY_TO = "eip155:8453:0xb2070a4a874e7141e551890a3642bf7b24a1a148";
const OTHER = "eip155:8453:0x1111111111111111111111111111111111111111";

test("一覧は fmf の 1 組。申告の出所と文と日付を持つ", () => {
  assert.equal(SELLER_DECLARED_WALLETS.length, 1);
  const w = SELLER_DECLARED_WALLETS[0];
  assert.equal(w.chain, "eip155:8453");
  assert.equal(w.payerId, FMF_WALLET);
  assert.equal(w.payeeId, FMF_PAY_TO);
  assert.equal(w.source, "Seller email to support@vet402.com, 2026-12-06 19:45 UTC");
  assert.equal(w.quote, "That wallet is ours, so please don't count its calls as buyer demand.");
  assert.equal(w.publicSource, "Seller email to vet402, 2026-12-06");
  assert.equal(w.addedOn, "2026-12-07");
  for (const x of SELLER_DECLARED_WALLETS) {
    assert.equal(x.payer, x.payer.toLowerCase());
    assert.equal(x.payee, x.payee.toLowerCase());
  }
});

test("isSellerDeclaredPair は組で照合する。payer だけ・payee だけでは当たらない", () => {
  assert.equal(isSellerDeclaredPair(FMF_WALLET, FMF_PAY_TO), true);
  assert.equal(isSellerDeclaredPair(FMF_WALLET.replace("0xd6cd", "0xD6cD"), FMF_PAY_TO), true);
  assert.equal(isSellerDeclaredPair(FMF_WALLET, OTHER), false);
  assert.equal(isSellerDeclaredPair(OTHER, FMF_PAY_TO), false);
  assert.equal(isSellerDeclaredPair(FMF_PAY_TO, FMF_WALLET), false);
  assert.equal(isSellerDeclaredPair(null, FMF_PAY_TO), false);
});

test("nextSellerDeclaredWashFlag: 一覧の外は動かさない。test と measurement は残す", () => {
  assert.equal(nextSellerDeclaredWashFlag("none", FMF_WALLET, FMF_PAY_TO), "self_deal");
  assert.equal(nextSellerDeclaredWashFlag("circular", FMF_WALLET, FMF_PAY_TO), "self_deal");
  assert.equal(nextSellerDeclaredWashFlag("self_deal", FMF_WALLET, FMF_PAY_TO), "self_deal");
  assert.equal(nextSellerDeclaredWashFlag("test", FMF_WALLET, FMF_PAY_TO), "test");
  assert.equal(nextSellerDeclaredWashFlag("measurement", FMF_WALLET, FMF_PAY_TO), "measurement");
  assert.equal(nextSellerDeclaredWashFlag("none", FMF_WALLET, OTHER), "none");
});

test("索引の sameCluster も申告の組を同一管理下と見る", () => {
  const src = readFileSync(join(ROOT, "src/lib/settlements/context.ts"), "utf8");
  assert.match(src, /if \(isSellerDeclaredPair\(payerId, payeeId\)\) return true;/);
});

test("backfill は既定が dry-run。apply だけが組の行を self_deal に書き、test と measurement は残す", async () => {
  const queries: string[] = [];
  const db = {
    execute: async (query: unknown) => {
      queries.push(sqlText(query));
      const text = queries[queries.length - 1];
      if (text.includes("GROUP BY wash_flag") && text.includes("FROM settlements")) {
        return [{ wash_flag: "none", rows: 129, payments: 129 }];
      }
      if (text.includes("GROUP BY wash_flag")) return [];
      if (text.includes("FROM settlement_daily") && text.includes("AS payments")) return [{ rows: 0, payments: 0 }];
      if (text.includes("UPDATE settlements")) return [{ n: 129 }];
      if (text.includes("count(*)")) return [{ n: 129 }];
      return [{ n: 0 }];
    },
  };
  const dry = await reclassifySellerDeclaredWallets(db, { apply: false });
  assert.equal(dry.apply, false);
  assert.equal(dry.settlementsToMove, 129);
  assert.equal(dry.dailyRowsToMove, 0);
  assert.equal(dry.settlementsMoved, 0);
  assert.equal(queries.some((q) => q.includes("UPDATE") || q.includes("DELETE")), false);
  assert.equal(dry.settlementsByFlag.none.rows, 129);

  queries.length = 0;
  const applied = await reclassifySellerDeclaredWallets(db, { apply: true });
  assert.equal(applied.settlementsMoved, 129);
  const update = queries.find((q) => q.includes("UPDATE settlements"));
  assert.ok(update);
  assert.match(update, /wash_flag = 'self_deal'/);
  assert.match(update, /NOT IN \('test', 'measurement', 'self_deal'\)/);
  assert.match(update, /0xd6cd400d93f01d97f737a85e16867c2aeb1003e5/);
  assert.match(update, /0xb2070a4a874e7141e551890a3642bf7b24a1a148/);
  const daily = queries.find((q) => q.includes("DELETE FROM settlement_daily"));
  assert.ok(daily);
  assert.match(daily, /'self_deal'/);
  assert.match(daily, /NOT IN \('test', 'measurement', 'self_deal'\)/);
});

test("公開文: 方法論の節と census の定義が一覧を指す。we / our / us、セミコロン、ダッシュ、対比が無い", () => {
  const page = readFileSync(join(ROOT, "src/app/observatory/methodology/page.tsx"), "utf8");
  const start = page.indexOf('id="seller-declared-wallets"');
  assert.ok(start > 0);
  const end = page.indexOf('sec-no">9.', start);
  const section = page.slice(start, end);
  assert.match(section, /SELLER_DECLARED_WALLETS\.map/);
  assert.match(CENSUS_DEFINITION, /methodology#seller-declared-wallets/);
  const added = CENSUS_DEFINITION.slice(
    CENSUS_DEFINITION.indexOf("self_deal (same EOA"),
    CENSUS_DEFINITION.indexOf("circular (reverse"),
  );
  const bits = [section, added, ...SELLER_DECLARED_WALLETS.flatMap((w) => [w.name, w.publicSource])];
  for (const s of bits) {
    assert.equal(/\b(we|our|us)\b/i.test(s), false, s.slice(0, 180));
    assert.equal(/[;—–]|--/.test(s), false, s.slice(0, 180));
    assert.equal(/, not the\b/i.test(s), false, s.slice(0, 180));
  }
});

test("私信の quote と宛先・時刻つきの source は公開面に出ない（内部の記録だけ）", () => {
  const surfaces = [
    readFileSync(join(ROOT, "src/app/observatory/methodology/page.tsx"), "utf8"),
    CENSUS_DEFINITION,
    readFileSync(join(ROOT, "src/lib/docs/api-endpoints-data.tsx"), "utf8"),
    readFileSync(join(ROOT, "public/llms.txt"), "utf8"),
    readFileSync(join(ROOT, "public/llms-full-prose.txt"), "utf8"),
  ];
  for (const text of surfaces) {
    assert.equal(/\bw\.quote\b|\.quote\}/.test(text), false);
    assert.equal(/\bw\.source\b/.test(text), false);
    for (const w of SELLER_DECLARED_WALLETS) {
      assert.equal(text.includes(w.quote), false);
      assert.equal(text.includes(w.source), false);
      assert.equal(text.includes("support@vet402.com, 2026-12-06"), false);
    }
  }
  const page = surfaces[0];
  const start = page.indexOf('id="seller-declared-wallets"');
  const section = page.slice(start, page.indexOf('sec-no">9.', start));
  assert.match(section, /\{w\.publicSource\}/);
  assert.equal(/<q>/.test(section), false);
});

function sqlText(query: unknown): string {
  const chunks = (query as { queryChunks?: unknown[] }).queryChunks ?? [];
  const out: string[] = [];
  const walk = (chunk: unknown) => {
    if (typeof chunk === "string") out.push(chunk);
    else if (Array.isArray(chunk)) chunk.forEach(walk);
    else if (chunk && typeof chunk === "object" && "value" in chunk) walk((chunk as { value: unknown }).value);
    else if (chunk && typeof chunk === "object" && "queryChunks" in chunk) {
      walk((chunk as { queryChunks: unknown }).queryChunks);
    }
  };
  chunks.forEach(walk);
  return out.join("");
}
