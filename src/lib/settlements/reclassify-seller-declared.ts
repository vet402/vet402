// ============================================================
// 既に索引した settlements / settlement_daily を、売り手が自分の財布だと申告した
// (payer, payee) の組について wash_flag self_deal へ揃える。
// 本番では scripts/backfill-seller-declared-wallets.ts から叩く。
// 既定は数えるだけ。--apply のときだけ書く。
//
// test（vet402 自身）と measurement（公開一覧の測定 payer）は動かさない。
// classifyWash の優先順位 test > measurement > self_deal > circular と同じ。
// 一覧に無い組（同じ財布が他の売り手に払った分を含む）は動かさない。
// settlement_daily は wash_flag が鍵なので、移す行は消して self_deal 側へ
// 件数と amount_sum を足す。同じ鍵が既にあれば足す。1 文で行う。
// 形は reclassify-measurement.ts の前例に倣う。
// ============================================================
import { sql, type SQL } from "drizzle-orm";
import { SELLER_DECLARED_WALLETS } from "./seller-declared-wallets";
import { rowsOf } from "./upsert";
import type { FlagTally } from "./reclassify-measurement";

type Executor = { execute: (query: SQL) => Promise<unknown> };

export type SellerDeclaredReclassReport = {
  apply: boolean;
  /** 一覧の組で、この実行が移す対象（test・measurement・既に self_deal は除く）。 */
  settlementsToMove: number;
  dailyRowsToMove: number;
  dailyPaymentsToMove: number;
  /** 移したあとの行数。dry-run では 0。 */
  settlementsMoved: number;
  dailyRowsMoved: number;
  /** 一覧の組が今持っている旗。 */
  settlementsByFlag: Record<string, FlagTally>;
  dailyByFlag: Record<string, FlagTally>;
};

/** eip155 は lower で照合する。他 chain は payer_id / payee_id の文字列のまま。 */
export function sellerDeclaredPairMatch(payer: SQL, payee: SQL): SQL {
  const parts: SQL[] = SELLER_DECLARED_WALLETS.map((w) =>
    w.chain.startsWith("eip155:")
      ? sql`(lower(${payer}) = ${w.payerId.toLowerCase()} AND lower(${payee}) = ${w.payeeId.toLowerCase()})`
      : sql`(${payer} = ${w.payerId} AND ${payee} = ${w.payeeId})`,
  );
  if (parts.length === 0) return sql`false`;
  return sql`(${sql.join(parts, sql` OR `)})`;
}

const MOVE = sql`wash_flag NOT IN ('test', 'measurement', 'self_deal')`;

function tally(rows: { wash_flag: string; rows: number; payments: number }[]): Record<string, FlagTally> {
  const out: Record<string, FlagTally> = {};
  for (const r of rows) out[r.wash_flag] = { rows: Number(r.rows), payments: Number(r.payments) };
  return out;
}

export async function reclassifySellerDeclaredWallets(
  db: Executor,
  opts: { apply: boolean },
): Promise<SellerDeclaredReclassReport> {
  const match = sellerDeclaredPairMatch(sql`payer_id`, sql`payee_id`);
  const settlementFlags = tally(
    rowsOf(
      await db.execute(sql`
        SELECT wash_flag, count(*)::int AS rows, count(*)::int AS payments
        FROM settlements
        WHERE ${match}
        GROUP BY wash_flag
      `),
    ),
  );
  const dailyFlags = tally(
    rowsOf(
      await db.execute(sql`
        SELECT wash_flag, count(*)::int AS rows, coalesce(sum(n), 0)::int AS payments
        FROM settlement_daily
        WHERE ${match}
        GROUP BY wash_flag
      `),
    ),
  );
  const settlementsToMove =
    rowsOf<{ n: number }>(
      await db.execute(sql`SELECT count(*)::int AS n FROM settlements WHERE ${match} AND ${MOVE}`),
    )[0]?.n ?? 0;
  const dailyMove = rowsOf<{ rows: number; payments: number }>(
    await db.execute(sql`
      SELECT count(*)::int AS rows, coalesce(sum(n), 0)::int AS payments
      FROM settlement_daily
      WHERE ${match} AND ${MOVE}
    `),
  )[0] ?? { rows: 0, payments: 0 };

  let settlementsMoved = 0;
  let dailyRowsMoved = 0;
  if (opts.apply) {
    const moved = rowsOf<{ n: number }>(
      await db.execute(sql`
        WITH moved AS (
          UPDATE settlements
          SET wash_flag = 'self_deal'
          WHERE ${match} AND ${MOVE}
          RETURNING 1
        )
        SELECT count(*)::int AS n FROM moved
      `),
    );
    settlementsMoved = Number(moved[0]?.n ?? 0);
    const daily = rowsOf<{ n: number }>(
      await db.execute(sql`
        WITH moved AS (
          DELETE FROM settlement_daily
          WHERE ${match} AND ${MOVE}
          RETURNING day, chain, payee_id, payer_id, source, attribution, endpoint_id, resource_id, n, amount_sum
        ),
        agg AS (
          SELECT day, chain, payee_id, payer_id, source, attribution, endpoint_id, resource_id,
                 sum(n)::int AS n, sum(amount_sum) AS amount_sum
          FROM moved
          GROUP BY day, chain, payee_id, payer_id, source, attribution, endpoint_id, resource_id
        ),
        upserted AS (
          INSERT INTO settlement_daily
            (day, chain, payee_id, payer_id, wash_flag, source, attribution, endpoint_id, resource_id, n, amount_sum)
          SELECT day, chain, payee_id, payer_id, 'self_deal', source, attribution, endpoint_id, resource_id, n, amount_sum
          FROM agg
          ON CONFLICT ON CONSTRAINT settlement_daily_key
          DO UPDATE SET
            n = settlement_daily.n + EXCLUDED.n,
            amount_sum = settlement_daily.amount_sum + EXCLUDED.amount_sum
          RETURNING 1
        )
        SELECT (SELECT count(*) FROM moved)::int AS n
      `),
    );
    dailyRowsMoved = Number(daily[0]?.n ?? 0);
  }

  return {
    apply: opts.apply,
    settlementsToMove: Number(settlementsToMove),
    dailyRowsToMove: Number(dailyMove.rows ?? 0),
    dailyPaymentsToMove: Number(dailyMove.payments ?? 0),
    settlementsMoved,
    dailyRowsMoved,
    settlementsByFlag: settlementFlags,
    dailyByFlag: dailyFlags,
  };
}
