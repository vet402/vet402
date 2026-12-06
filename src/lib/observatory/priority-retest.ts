// ============================================================
// 有料の優先測り直し（SAFE_PAY C3・H-SELLER-RETEST-PAID）。2026-12-07 オーナー承認で開いた。
//
// 申し込みから L0 を 1 時間以内、L1 を 24 時間以内に回す。今ある無料の seller_retest（版管理の一覧・毎日のバッチ）とは別の経路で、
// 無料の申し込み（https://vet402.com/sellers/plan）は残す。
//   - 値段: 1 回 5 USDC（PRIORITY_RETEST_PRICE_UNITS = 5000000・6 桁）。Base の USDC（eip155:8453）・exact だけ。
//     受け取り先と検証は /api/v1/paid/check と同じ（PAID_CHECK_BASE_PAYTO・parsePaymentHeader・checkSignature・CDP の verify/settle）。
//     paid/check の x402 の口は Base だけなので、ここも Celo では受けない。
//   - 申し込みの受け口: POST /api/v1/sellers/priority-retest（priority-retest-intake.ts）。支払いが無ければ 402。
//     settle の後、x402_overage_payments（route = paid:priority-retest）への 1 行と priority_retest_requests への 1 行を
//     1 つの SQL 文で入れる。x402_overage_payments.tx の UNIQUE で、同じ tx では 2 回申し込めない。
//   - 回す側: /api/cron/priority-retest（毎時）。
//   - L0 は probeEndpoint を 1 回。L1 は長い待ちの経路と同じく runL1Batch の 1 件指定（onlyEndpointId）で買う。
//     1 件指定の経路なので、L0 の pass・自分の除外・日次の予算・売り手ごとの上限は毎日のバッチと同じものが掛かる。
//   - 対象は目録に載った active の掲載だけ（目録に無い URL は払う前に 404）。
//   - やめる線: 2027-01-16 までに有料の申し込みが 0 件なら閉じる（PRIORITY_RETEST_PRICED を false に戻す）。
//   - 払っても判定は変わらない（測る時期が早まるだけ）。
// ============================================================
import { and, eq, sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { x402Endpoints } from "@/lib/db/schema";
import { isMissingSchemaError } from "@/lib/db/pg-errors";
import { rowsOf } from "@/lib/settlements/upsert";
import { L1_REQUEST_TIMEOUT_MS } from "./l1-timing";
import type { runL1Batch, L1BatchSummary } from "./l1-runner";
import type { probeEndpoint, ProbeResult } from "./l0-probe";

/** 開いている（2026-12-07 オーナー承認）。false に戻すと受け口は 503、毎時の cron は DB を触らずに返す。 */
export const PRIORITY_RETEST_PRICED = true;

export { PRIORITY_RETEST_FREE_PATH, PRIORITY_RETEST_PRICE_UNITS, priorityRetestPriceAtomic, priorityRetestPriceLabel } from "./priority-retest-price";
/** x402_overage_payments.route と client_usage_paid_daily.route の語。 */
export const PRIORITY_RETEST_ROUTE = "paid:priority-retest";

export const PRIORITY_RETEST_L0_WITHIN_MS = 60 * 60 * 1000;
export const PRIORITY_RETEST_L1_WITHIN_MS = 24 * 60 * 60 * 1000;
/** 1 回の cron で L1 を買う上限（長い待ちと同じ 300 秒の内に収める）。 */
export const PRIORITY_RETEST_L1_MAX_PER_RUN = 2;

export type PriorityRetestRow = {
  id: string;
  url: string;
  method: "GET" | "POST";
  host: string;
  network: string;
  payTo: string;
  requestedAt: Date;
  l0DueAt: Date;
  l1DueAt: Date;
  l0DoneAt: Date | null;
  l1DoneAt: Date | null;
  status: "pending" | "l0_done" | "done" | "expired" | "refused";
};

export type PriorityRetestInput = { url: string; method?: string; network?: string; payTo?: string };

const SUPPORTED_NETWORKS = new Set(["eip155:8453", "eip155:42220"]);

/** 申し込みを 1 行に直す。期限は受けた時刻から L0 1 時間・L1 24 時間。 */
export function newPriorityRetestRequest(
  input: PriorityRetestInput,
  now: Date,
  id: string,
): { ok: true; row: PriorityRetestRow } | { ok: false; error: "invalid_url" | "invalid_method" | "unsupported_network" | "invalid_pay_to" } {
  let u: URL;
  try {
    u = new URL(input.url);
  } catch {
    return { ok: false, error: "invalid_url" };
  }
  if (u.protocol !== "https:" || u.username !== "" || u.password !== "" || input.url.length > 2048) return { ok: false, error: "invalid_url" };
  const method = (input.method ?? "GET").toUpperCase();
  if (method !== "GET" && method !== "POST") return { ok: false, error: "invalid_method" };
  const network = input.network ?? "eip155:8453";
  if (!SUPPORTED_NETWORKS.has(network)) return { ok: false, error: "unsupported_network" };
  const payTo = input.payTo ?? "";
  if (!/^0x[0-9a-fA-F]{40}$/.test(payTo)) return { ok: false, error: "invalid_pay_to" };
  return {
    ok: true,
    row: {
      id,
      url: input.url,
      method,
      host: u.hostname.toLowerCase(),
      network,
      payTo: payTo.toLowerCase(),
      requestedAt: now,
      l0DueAt: new Date(now.getTime() + PRIORITY_RETEST_L0_WITHIN_MS),
      l1DueAt: new Date(now.getTime() + PRIORITY_RETEST_L1_WITHIN_MS),
      l0DoneAt: null,
      l1DoneAt: null,
      status: "pending",
    },
  };
}

export type PriorityRetestStep = { l0: boolean; l1: boolean; l0Late: boolean; l1Late: boolean };

/** この行で今やること。L0 は済むまで毎回、L1 は L0 の後に。期限を過ぎたら late を立てる（止めはしない）。 */
export function planPriorityRetest(row: PriorityRetestRow, now: Date): PriorityRetestStep {
  if (row.status === "done" || row.status === "expired" || row.status === "refused") return { l0: false, l1: false, l0Late: false, l1Late: false };
  const l0 = row.l0DoneAt === null;
  const l1 = !l0 && row.l1DoneAt === null;
  return { l0, l1, l0Late: l0 && now > row.l0DueAt, l1Late: row.l1DoneAt === null && now > row.l1DueAt };
}

export type PriorityRetestDb = { execute: (q: ReturnType<typeof sql>) => Promise<unknown> };
type Exec = PriorityRetestDb;

function rowOf(r: Record<string, unknown>): PriorityRetestRow {
  const d = (v: unknown) => (v === null || v === undefined ? null : new Date(v as string));
  return {
    id: String(r.id),
    url: String(r.url),
    method: String(r.method) as "GET" | "POST",
    host: String(r.host),
    network: String(r.network),
    payTo: String(r.pay_to),
    requestedAt: d(r.requested_at)!,
    l0DueAt: d(r.l0_due_at)!,
    l1DueAt: d(r.l1_due_at)!,
    l0DoneAt: d(r.l0_done_at),
    l1DoneAt: d(r.l1_done_at),
    status: String(r.status) as PriorityRetestRow["status"],
  };
}

/** 回す対象（pending と l0_done）。表が無ければ "no_table"。 */
export async function openPriorityRetests(db: Exec): Promise<PriorityRetestRow[] | "no_table"> {
  try {
    const rows = rowsOf<Record<string, unknown>>(
      await db.execute(sql`
        SELECT id, url, method, host, network, pay_to, requested_at, l0_due_at, l1_due_at, l0_done_at, l1_done_at, status
        FROM priority_retest_requests WHERE status IN ('pending', 'l0_done') ORDER BY l1_due_at LIMIT 50
      `),
    );
    return rows.map(rowOf);
  } catch (error) {
    if (isMissingSchemaError(error)) return "no_table";
    throw error;
  }
}

export type PriorityRetestDeps = {
  priced?: boolean;
  db?: Exec | null;
  now?: () => Date;
  probe?: (target: Parameters<typeof probeEndpoint>[0]) => Promise<ProbeResult>;
  resolveEndpointId?: (row: PriorityRetestRow) => Promise<string | null>;
  runBatch?: (options: Parameters<typeof runL1Batch>[0]) => Promise<L1BatchSummary>;
  maxL1PerRun?: number;
};

export type PriorityRetestSummary =
  | { skipped: "not_priced" | "no_db" | "no_table" }
  | { skipped: null; open: number; l0Ran: number; l1Ran: number; refused: number; late: string[] };

export type CatalogListing = { id: string; network: string | null; payTo: string | null };

/** 目録に載った active の掲載（URL と method が一致するもの）。無ければ null。 */
export async function findCatalogListing(url: string, method: "GET" | "POST"): Promise<CatalogListing | null> {
  const db = getDb();
  if (!db) return null;
  const rows = await db
    .select({ id: x402Endpoints.id, network: x402Endpoints.network, payTo: x402Endpoints.payTo })
    .from(x402Endpoints)
    .where(
      and(
        eq(x402Endpoints.resourceUrl, url),
        eq(sql`upper(coalesce(nullif(${x402Endpoints.method}, ''), 'GET'))`, method),
        eq(x402Endpoints.status, "active"),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

async function resolveActiveEndpointId(row: PriorityRetestRow): Promise<string | null> {
  return (await findCatalogListing(row.url, row.method))?.id ?? null;
}

/** 表が本番にあるか（払わせる前に確かめる。無い表へ settle の後に書いて落ちないように）。 */
export async function priorityRetestTableReady(db: Exec): Promise<boolean> {
  try {
    await db.execute(sql`SELECT 1 FROM priority_retest_requests LIMIT 0`);
    await db.execute(sql`SELECT 1 FROM x402_overage_payments LIMIT 0`);
    return true;
  } catch (error) {
    if (isMissingSchemaError(error)) return false;
    throw error;
  }
}

/** 同じ掲載のまだ済んでいない申し込み。あれば払わせずに 409 で返す（2 回払っても早くならない）。 */
export async function openPriorityRetestFor(db: Exec, url: string, method: string): Promise<PriorityRetestRow | null> {
  const rows = rowsOf<Record<string, unknown>>(
    await db.execute(sql`
      SELECT id, url, method, host, network, pay_to, requested_at, l0_due_at, l1_due_at, l0_done_at, l1_done_at, status
      FROM priority_retest_requests WHERE url = ${url} AND method = ${method} AND status IN ('pending', 'l0_done')
      ORDER BY requested_at DESC LIMIT 1
    `),
  );
  return rows[0] ? rowOf(rows[0]) : null;
}

export type PriorityRetestPayment = {
  network: string;
  payer: string | null;
  amountAtomic: string;
  tx: string;
  isOwnWallet: boolean;
};

/**
 * 払われた申し込みを 1 つの SQL 文で入れる。x402_overage_payments に支払いの 1 行（paid/check と同じ列・route だけ違う）、
 * priority_retest_requests に申し込みの 1 行（payment_ref = tx）。tx が既にあれば（同じ支払いの 2 回目）どちらも入れず "reused"。
 * neon-http は対話のトランザクションを持たないので、CTE の 1 文で原子的にする。
 */
export async function insertPaidPriorityRetest(
  db: Exec,
  row: PriorityRetestRow,
  payment: PriorityRetestPayment,
): Promise<"inserted" | "reused"> {
  const rows = rowsOf<{ id: string }>(
    await db.execute(sql`
      WITH claim AS (
        INSERT INTO x402_overage_payments (network, rail, payer, amount_atomic, tx, route, is_own_wallet)
        VALUES (${payment.network}, 'x402', ${payment.payer}, ${payment.amountAtomic}, ${payment.tx}, ${PRIORITY_RETEST_ROUTE}, ${payment.isOwnWallet})
        ON CONFLICT (tx) DO NOTHING
        RETURNING tx
      )
      INSERT INTO priority_retest_requests (id, url, method, host, network, pay_to, requested_at, l0_due_at, l1_due_at, payment_ref, status)
      SELECT ${row.id}::uuid, ${row.url}, ${row.method}, ${row.host}, ${row.network}, ${row.payTo},
             ${row.requestedAt.toISOString()}::timestamptz, ${row.l0DueAt.toISOString()}::timestamptz, ${row.l1DueAt.toISOString()}::timestamptz,
             claim.tx, 'pending'
      FROM claim
      RETURNING id
    `),
  );
  return rows.length === 1 ? "inserted" : "reused";
}

/**
 * settle の結果が分からないとき（facilitator が答えなかった）。支払いが済んでいる見込みがあるので申し込みは受け、
 * payment_ref に unknown:<from>:<nonce> を残して手で突き合わせる。同じ署名の 2 回目は入れない。売上の表には書かない。
 */
export async function insertUnknownPaymentPriorityRetest(db: Exec, row: PriorityRetestRow, paymentRef: string): Promise<"inserted" | "reused"> {
  const rows = rowsOf<{ id: string }>(
    await db.execute(sql`
      INSERT INTO priority_retest_requests (id, url, method, host, network, pay_to, requested_at, l0_due_at, l1_due_at, payment_ref, status)
      SELECT ${row.id}::uuid, ${row.url}, ${row.method}, ${row.host}, ${row.network}, ${row.payTo},
             ${row.requestedAt.toISOString()}::timestamptz, ${row.l0DueAt.toISOString()}::timestamptz, ${row.l1DueAt.toISOString()}::timestamptz,
             ${paymentRef}, 'pending'
      WHERE NOT EXISTS (SELECT 1 FROM priority_retest_requests WHERE payment_ref = ${paymentRef})
      RETURNING id
    `),
  );
  return rows.length === 1 ? "inserted" : "reused";
}

export async function runPriorityRetest(deps: PriorityRetestDeps = {}): Promise<PriorityRetestSummary> {
  if (!(deps.priced ?? PRIORITY_RETEST_PRICED)) return { skipped: "not_priced" };
  const db = deps.db === undefined ? getDb() : deps.db;
  if (!db) return { skipped: "no_db" };
  const open = await openPriorityRetests(db);
  if (open === "no_table") return { skipped: "no_table" };
  const now = deps.now ?? (() => new Date());
  const probe = deps.probe ?? (async (t) => (await import("./l0-probe")).probeEndpoint(t));
  const runBatch = deps.runBatch ?? (async (o) => (await import("./l1-runner")).runL1Batch(o));
  const resolve = deps.resolveEndpointId ?? resolveActiveEndpointId;
  const maxL1 = deps.maxL1PerRun ?? PRIORITY_RETEST_L1_MAX_PER_RUN;
  let l0Ran = 0;
  let l1Ran = 0;
  let refused = 0;
  const late: string[] = [];
  for (const row of open) {
    const step = planPriorityRetest(row, now());
    if (step.l0Late || step.l1Late) late.push(row.id);
    if (step.l0) {
      const endpointId = await resolve(row);
      if (!endpointId) {
        await db.execute(sql`UPDATE priority_retest_requests SET status = 'refused' WHERE id = ${row.id}`);
        refused++;
        continue;
      }
      await probe({ resourceUrl: row.url, method: row.method, payTo: row.payTo, network: row.network, priceAmount: null, priceAsset: null } as Parameters<typeof probeEndpoint>[0]);
      await db.execute(sql`UPDATE priority_retest_requests SET l0_done_at = now(), status = 'l0_done' WHERE id = ${row.id}`);
      l0Ran++;
      continue; // L1 は次の回（L0 の結果を読んでから）。毎時なので 24 時間の内に十分回る。
    }
    if (step.l1 && l1Ran < maxL1) {
      const endpointId = await resolve(row);
      if (!endpointId) {
        await db.execute(sql`UPDATE priority_retest_requests SET status = 'refused' WHERE id = ${row.id}`);
        refused++;
        continue;
      }
      await runBatch({ onlyEndpointId: endpointId, limit: 1, timeoutMs: L1_REQUEST_TIMEOUT_MS });
      await db.execute(sql`UPDATE priority_retest_requests SET l1_done_at = now(), status = 'done' WHERE id = ${row.id}`);
      l1Ran++;
    }
  }
  return { skipped: null, open: open.length, l0Ran, l1Ran, refused, late };
}
