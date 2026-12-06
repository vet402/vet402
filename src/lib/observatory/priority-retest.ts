// ============================================================
// 有料の優先測り直し（SAFE_PAY C3・H-SELLER-RETEST-PAID・2026-12-06）。値付けと決済の口の手前まで。
//
// 申し込みから L0 を 1 時間以内、L1 を 24 時間以内に回す。今ある無料の seller_retest（版管理の一覧・毎日のバッチ）とは別の経路。
//   - 申し込みの受け口: POST /api/v1/sellers/priority-retest（今は 503 priced:false で閉じている）
//   - 回す側: /api/cron/priority-retest（毎時）。PRIORITY_RETEST_PRICED が false の間は DB も触らずに返す。
//   - L0 は probeEndpoint を 1 回。L1 は長い待ちの経路と同じく runL1Batch の 1 件指定（onlyEndpointId）で買う。
//     1 件指定の経路なので、L0 の pass・自分の除外・日次の予算・売り手ごとの上限は毎日のバッチと同じものが掛かる。
//   - 対象は目録に載った active の掲載だけ（目録に無い URL は refused）。
//
// 開く 1 行: 下の PRIORITY_RETEST_PRICED を true にする。ただし受け口は決済の確認（verifyPriorityRetestPayment）が
// まだ無いので 501 payment_not_wired を返し、表（scripts/sql/2026-12-06-safepay-reports.sql の priority_retest_requests）も
// 本番に無い。値段・Stripe の Price・x402 の受け口はオーナー承認の後に別に作る。
// ============================================================
import { and, eq, sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { x402Endpoints } from "@/lib/db/schema";
import { isMissingSchemaError } from "@/lib/db/pg-errors";
import { rowsOf } from "@/lib/settlements/upsert";
import { L1_REQUEST_TIMEOUT_MS } from "./l1-timing";
import type { runL1Batch, L1BatchSummary } from "./l1-runner";
import type { probeEndpoint, ProbeResult } from "./l0-probe";

/** 値付けと決済の口がオーナー承認で決まるまで false。true にすると毎時の cron が申し込みを回し始める。 */
export const PRIORITY_RETEST_PRICED = false;

export const PRIORITY_RETEST_L0_WITHIN_MS = 60 * 60 * 1000;
export const PRIORITY_RETEST_L1_WITHIN_MS = 24 * 60 * 60 * 1000;
/** 1 回の cron で L1 を買う上限（長い待ちと同じ 300 秒の内に収める）。 */
export const PRIORITY_RETEST_L1_MAX_PER_RUN = 2;
/** 無料の申し込みの入口（売り手頁の案内と同じ）。 */
export const PRIORITY_RETEST_FREE_PATH = "https://vet402.com/sellers/plan";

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

/**
 * 決済の確認。値付けと決済の口（Stripe の Price か x402 の受け口）がオーナー承認で決まるまで作らない。
 * null の間、受け口は PRIORITY_RETEST_PRICED が true でも 501 payment_not_wired を返す。
 */
export const verifyPriorityRetestPayment: ((paymentRef: string) => Promise<boolean>) | null = null;

type Exec = { execute: (q: ReturnType<typeof sql>) => Promise<unknown> };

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

async function resolveActiveEndpointId(row: PriorityRetestRow): Promise<string | null> {
  const db = getDb();
  if (!db) return null;
  const rows = await db
    .select({ id: x402Endpoints.id })
    .from(x402Endpoints)
    .where(
      and(
        eq(x402Endpoints.resourceUrl, row.url),
        eq(sql`upper(coalesce(nullif(${x402Endpoints.method}, ''), 'GET'))`, row.method),
        eq(x402Endpoints.status, "active"),
      ),
    )
    .limit(1);
  return rows[0]?.id ?? null;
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
