#!/usr/bin/env -S npx tsx
// ============================================================
// 売り手が自分の財布だと申告した組（src/lib/settlements/seller-declared-wallets.ts）を
// settlements と settlement_daily で wash_flag self_deal に揃える。
//
// test（vet402 自身）と measurement は動かさない。一覧に無い組は動かさない。
// 既定は数えるだけ。書くのは --apply のときだけ。
//
// 本番 DB への --apply はオーナー承認の後だけ。実行は vet402 セッションがやる。
//
//   DATABASE_URL=... npx tsx scripts/backfill-seller-declared-wallets.ts
//   DATABASE_URL=... npx tsx scripts/backfill-seller-declared-wallets.ts --apply
//
// 2 回目の --apply は移す行が 0 になる（冪等）。
// 実行後、センサスと seller facts の settlement_30d_real は wash_flag none だけを
// 数えるので、移した件数ぶん real が減り、wash.self_deal が増える。
// 生行は 30 日で settlement_daily へ畳まれる。どちらに居ても移す。
// ============================================================
import { getDb } from "@/lib/db/client";
import { SELLER_DECLARED_WALLETS } from "@/lib/settlements/seller-declared-wallets";
import { reclassifySellerDeclaredWallets } from "@/lib/settlements/reclassify-seller-declared";

async function main() {
  const apply = process.argv.includes("--apply");
  const db = getDb();
  if (!db) throw new Error("DATABASE_URL is not configured");
  const report = await reclassifySellerDeclaredWallets(db, { apply });
  console.log(
    JSON.stringify(
      {
        pairs: SELLER_DECLARED_WALLETS.map((w) => ({ name: w.name, payerId: w.payerId, payeeId: w.payeeId })),
        ...report,
      },
      null,
      2,
    ),
  );
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
