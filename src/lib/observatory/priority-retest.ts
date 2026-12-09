import { createHmac } from "node:crypto";
// ============================================================
// 有料の優先測り直し（SAFE_PAY C3・H-SELLER-RETEST-PAID）。2026-12-07 オーナー承認で開いた。
//
// 申し込みから L0 を 1 時間以内に回し、L1 は 24 時間のうち毎時の回で買いを試す（買えなければ expired で閉じ、運営者が返金する）。今ある無料の seller_retest（版管理の一覧・毎日のバッチ）とは別の経路で、
// 無料の申し込み（https://vet402.com/sellers/plan）は残す。
//   - 値段: 1 回 5 USDC（PRIORITY_RETEST_PRICE_UNITS = 5000000・6 桁）。Base の USDC（eip155:8453）・exact だけ。
//     受け取り先と検証は /api/v1/paid/check と同じ（PAID_CHECK_BASE_PAYTO・parsePaymentHeader・checkSignature・CDP の verify/settle）。
//     paid/check の x402 の口は Base だけなので、ここも Celo では受けない。
//   - 申し込みの受け口: POST /api/v1/sellers/priority-retest（priority-retest-intake.ts）。支払いが無ければ 402。
//     払わせる前に、毎時の回が今この掲載を買えるか（停止スイッチ・日次の予算・売り手ごとの上限・冷却など）を
//     l1-runner.ts の priorityRetestPurchaseGate で確かめ、買えなければ settle せずに断る（2026-12-09）。
//     settle の前に申し込みの行を「予約」（payment_ref = reserved:<from>:<nonce>）で入れる。(url, method) の開いた行
//     （pending・l0_done）は部分一意索引 priority_retest_requests_open_uq で 1 つだけなので、同時の 2 つの申し込みの片方は
//     settle の前に 409 already_queued で断られる（2026-12-09・scripts/sql/2026-12-09-priority-retest-open-uq.sql）。
//     settle が済んだら x402_overage_payments（route = paid:priority-retest）への 1 行と、予約の payment_ref を tx に替える更新を
//     1 つの SQL 文で行う。settle が断られたら予約を消す。結果が分からなければ予約を unknown:<from>:<nonce> に替えて残す。
//     x402_overage_payments.tx の UNIQUE で、同じ tx では 2 回申し込めない。
//     予約のまま 15 分を過ぎた行（settle の後に書けなかった・消せなかった）は毎時の回が refused で閉じ、運営者が鎖の上で確かめる。
//   - 回す側: /api/cron/priority-retest（毎時）。
//   - L0 は probeEndpoint を 1 回。結果は毎時の L0 と同じ insertProbeWithTransition で x402_l0_probes に書く（2026-12-09 監査）。
//     pass のときだけ l0_done にする。pass でなければ pending のまま次の毎時の回で測り直し、l1_due_at までに pass が無ければ expired（返金）。
//     L1 の回（runL1Batch）は最新の L0 が pass の掲載しか買わないので、この申し込みの後に書いた L0 を読んで買う。
//     L1 は長い待ちの経路と同じく runL1Batch の 1 件指定（onlyEndpointId）で買う。
//     1 件指定の経路なので、L0 の pass・自分の除外・日次の予算・売り手ごとの上限は毎日のバッチと同じものが掛かる。
//     スイープ窓（通常 6 日・成熟 30 日）だけは掛けず、申し込み id ごとに 1 回で締める（priorityRetestRequestId・2026-12-09）。
//     盲検の標本には入れない。盲検の判定は毎日のバッチで測る。
//   - 対象は目録に載った active の掲載だけ（目録に無い URL は払う前に 404）。
//   - 「済み」（done）は、この申し込みのために買った有料の試行（x402_l1_purchases の raw_response_meta.priorityRetestId が申し込みの id・
//     盲検でない（blind_until IS NULL）・PAID_ATTEMPT_STATUSES）が記帳されたときだけ（2026-12-09 監査で絞った）。毎日のバッチや盲検の
//     購入では済みにしない。runL1Batch を呼んだだけでも済みにしない。根拠の購入の id は l1_purchase_id に残し、GET ?id= で返す。
//     予算・停止スイッチ・売り手の上限で買えなかったら l0_done のまま、次の毎時の回で買い直す。
//   - 返金が要る状態は expired（l1_due_at までに有料の試行が無かった）と refused（払った後に目録から外れた）の 2 つ。
//     どちらも払われた申し込みなので、閉じるときに運営者向けの知らせ（logServerErrorSafe・既存のアラートの経路）へ 1 行出す。
//     公開の約束（2026-12-09 オーナー承認・terms §17）: 運営者（the operator）が閉じてから 7 日以内に、払った財布へ同じ額の USDC を
//     手で返す。返金はここでは実行しない（自動の送金はしない）。対象の一覧は scripts/priority-retest-refunds.ts（読むだけ）。
//   - やめる線: 2027-01-16 までに有料の申し込みが 0 件なら閉じる（PRIORITY_RETEST_PRICED を false に戻す）。
//   - 払っても良い判定は買えない（測る時期が早まるだけ。新しい購入で判定はどちらにも動きうる）。
//   - 1 回の cron は全体で PRIORITY_RETEST_RUN_BUDGET_MS（240 秒・maxDuration 300 より短い）を過ぎたら新しい L0・L1 を始めず、残りは次の回へ。
// ============================================================
import { and, eq, sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { x402Endpoints } from "@/lib/db/schema";
import { isMissingSchemaError } from "@/lib/db/pg-errors";
import { rowsOf } from "@/lib/settlements/upsert";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { PAID_ATTEMPT_STATUSES } from "./l1-public-aggregate";
import { L1_REQUEST_TIMEOUT_MS } from "./l1-timing";
import type { runL1Batch, L1BatchSummary } from "./l1-runner";
import type { probeEndpoint, ProbeResult } from "./l0-probe";
import type { ProbeWriterDb } from "./probe-transition";

/** 開いている（2026-12-07 オーナー承認）。false に戻すと受け口は 503、毎時の cron は DB を触らずに返す。 */
export const PRIORITY_RETEST_PRICED = true;

export { PRIORITY_RETEST_FREE_PATH, PRIORITY_RETEST_PAUSED, PRIORITY_RETEST_PRICE_UNITS, priorityRetestPriceAtomic, priorityRetestPriceLabel } from "./priority-retest-price";
/** x402_overage_payments.route と client_usage_paid_daily.route の語。 */
export const PRIORITY_RETEST_ROUTE = "paid:priority-retest";

export const PRIORITY_RETEST_L0_WITHIN_MS = 60 * 60 * 1000;
export const PRIORITY_RETEST_L1_WITHIN_MS = 24 * 60 * 60 * 1000;
/** 1 回の cron で L1 を買う上限（長い待ちと同じ 300 秒の内に収める）。 */
export const PRIORITY_RETEST_L1_MAX_PER_RUN = 2;
/** 1 回の cron の全体の時間の上限。過ぎたら新しい L0・L1 を始めず、残りは次の毎時の回へ（cron の maxDuration 300 秒より短く）。 */
export const PRIORITY_RETEST_RUN_BUDGET_MS = 240_000;
/** 1 回の cron で測る優先の L0 の上限（2026-12-09 監査 6 回目・応答しない掲載で時間の枠を使い切らせない）。 */
export const PRIORITY_RETEST_L0_MAX_PER_RUN = 8;
/** 返金の締め切り（申し込み時刻から。閉じた時刻の列が無いので、閉じた時刻 + 7 日より早いか同じ）。 */
export const PRIORITY_RETEST_REFUND_WITHIN_MS = 7 * 24 * 60 * 60 * 1000;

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
  /** 支払いの tx（または unknown:<from>:<nonce>）。返金の突き合わせに使う。読まなかった行は null。 */
  paymentRef?: string | null;
};

/** 払われたのに L1 を買えずに閉じた状態。返金が要る（返金は人が決める・ここでは実行しない）。 */
export const PRIORITY_RETEST_REFUND_NEEDED_STATUSES = ["expired", "refused"] as const;
export function priorityRetestNeedsRefund(status: PriorityRetestRow["status"]): boolean {
  return (PRIORITY_RETEST_REFUND_NEEDED_STATUSES as readonly string[]).includes(status);
}
/** 運営者向けの知らせの見出し（logServerErrorSafe の context）。テストはこの文字列で拾う。 */
export const PRIORITY_RETEST_REFUND_LOG_TAG = "priority-retest.refund_needed";

/**
 * 公開の状態 JSON（/api/v1/observatory/state の priorityRetestClosedUnmet・2026-12-09）。払われたのに有料の L1 を買えずに閉じた
 * 申し込み（expired・refused＝返金を人が決める対象）の件数と、その中で最も古い申し込みの時刻だけ。申し込みの id・払い手・tx・URL・
 * ホストは出さない。本番 DB を読めない外の見張りが、件数の増加と最古の時刻で気づけるようにする。
 * 2026-12-09 監査（SRE#2）: 払いが確かめられた行（payment_ref が tx。reserved: でも unknown: でもない）と、払いが不明な行
 * （unknown:・reserved: のまま閉じた。settle の後に書けなかった・結果が分からなかった。鎖の上で確かめてから返す）を分けて出す。
 * count は 2 つの和。返金を済ませた印の列は無い（足すのは DDL・返金済みは執行部が別の台帳で持つ）ので、件数は閉じた累計
 * （返金の後も減らない）。表が無ければ count 0。
 */
export type PriorityRetestClosedUnmetPart = { count: number; oldestRequestedAt: string | null };
export type PriorityRetestClosedUnmet =
  | {
      status: "ok";
      count: number;
      oldestRequestedAt: string | null;
      paymentConfirmed: PriorityRetestClosedUnmetPart;
      paymentUnconfirmed: PriorityRetestClosedUnmetPart;
      statuses: readonly string[];
      readAt: string;
    }
  | { status: "unavailable"; readAt: string };

/** payment_ref が確かめられた支払い（tx）か。null・reserved:・unknown: は不明。SQL（confirmedPaymentSql）と同じ線。 */
export function priorityRetestPaymentConfirmed(paymentRef: string | null): boolean {
  return paymentRef !== null && paymentRef !== "" && !paymentRef.startsWith("reserved:") && !paymentRef.startsWith("unknown:");
}
const confirmedPaymentSql = sql`(coalesce(payment_ref, '') <> '' AND payment_ref NOT LIKE 'reserved:%' AND payment_ref NOT LIKE 'unknown:%')`;

export async function readPriorityRetestClosedUnmet(db: PriorityRetestDb | null, now: Date = new Date()): Promise<PriorityRetestClosedUnmet> {
  const readAt = now.toISOString();
  if (!db) return { status: "unavailable", readAt };
  const statuses = PRIORITY_RETEST_REFUND_NEEDED_STATUSES;
  const empty = { count: 0, oldestRequestedAt: null };
  try {
    const rows = rowsOf<{
      n_confirmed: string | number;
      oldest_confirmed: string | Date | null;
      n_unconfirmed: string | number;
      oldest_unconfirmed: string | Date | null;
    }>(
      await db.execute(sql`
        SELECT count(*) FILTER (WHERE ${confirmedPaymentSql}) AS n_confirmed,
               min(requested_at) FILTER (WHERE ${confirmedPaymentSql}) AS oldest_confirmed,
               count(*) FILTER (WHERE NOT ${confirmedPaymentSql}) AS n_unconfirmed,
               min(requested_at) FILTER (WHERE NOT ${confirmedPaymentSql}) AS oldest_unconfirmed
        FROM priority_retest_requests
        WHERE status IN (${sql.join(statuses.map((st) => sql`${st}`), sql`, `)})
      `),
    );
    const r = rows[0];
    const iso = (v: string | Date | null | undefined) => (v === null || v === undefined ? null : new Date(v).toISOString());
    const paymentConfirmed = { count: Number(r?.n_confirmed ?? 0), oldestRequestedAt: iso(r?.oldest_confirmed) };
    const paymentUnconfirmed = { count: Number(r?.n_unconfirmed ?? 0), oldestRequestedAt: iso(r?.oldest_unconfirmed) };
    const oldest = [paymentConfirmed.oldestRequestedAt, paymentUnconfirmed.oldestRequestedAt].filter((v): v is string => v !== null).sort()[0] ?? null;
    return {
      status: "ok",
      count: paymentConfirmed.count + paymentUnconfirmed.count,
      oldestRequestedAt: oldest,
      paymentConfirmed,
      paymentUnconfirmed,
      statuses,
      readAt,
    };
  } catch (error) {
    if (isMissingSchemaError(error)) return { status: "ok", count: 0, oldestRequestedAt: null, paymentConfirmed: empty, paymentUnconfirmed: empty, statuses, readAt };
    logServerErrorSafe("priority-retest.closed_unmet_read", error);
    return { status: "unavailable", readAt };
  }
}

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
    paymentRef: r.payment_ref === null || r.payment_ref === undefined ? null : String(r.payment_ref),
  };
}

/** 回す対象（pending と l0_done）。表が無ければ "no_table"。 */
export async function openPriorityRetests(db: Exec): Promise<PriorityRetestRow[] | "no_table"> {
  try {
    const rows = rowsOf<Record<string, unknown>>(
      await db.execute(sql`
        SELECT id, url, method, host, network, pay_to, requested_at, l0_due_at, l1_due_at, l0_done_at, l1_done_at, status, payment_ref
        FROM priority_retest_requests WHERE status IN ('pending', 'l0_done')
          AND coalesce(payment_ref, '') NOT LIKE ${PRIORITY_RETEST_RESERVED_PREFIX + "%"}
        -- 2026-12-09 監査 6 回目: L0 待ちは l0_due_at（pass でなければ 1 時間先へ回す）の順、L1 待ちは l1_due_at の順。
        -- 応答しない掲載を並べて先頭を占め、正直な申し込みを後回しにし続ける形を断つ（順番に回る）。
        -- L1 待ち（l0_done）を先に取る。L0 の通らない申し込みを並べても、先に L0 を通った申し込みが取り出されない形を作らない。
        ORDER BY CASE WHEN status = 'l0_done' THEN 0 ELSE 1 END, CASE WHEN status = 'pending' THEN l0_due_at ELSE l1_due_at END, requested_at, id LIMIT 50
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
  /** L0 の測り先（目録の掲載の URL・method・宣言の受け取り先・網・額）。既定は x402_endpoints を id で読む。無ければ null。 */
  loadProbeTarget?: (endpointId: string) => Promise<Parameters<typeof probeEndpoint>[0] | null>;
  /** L0 の結果を x402_l0_probes に書く。既定は毎時の L0 と同じ insertProbeWithTransition。 */
  writeProbe?: (endpointId: string, result: ProbeResult, requestId: string) => Promise<void>;
  /** 経過時間の時計（ミリ秒）。既定は Date.now。 */
  nowMs?: () => number;
  /** 1 回の cron の全体の時間の上限（既定 PRIORITY_RETEST_RUN_BUDGET_MS）。 */
  runBudgetMs?: number;
  /** 1 回の cron で測る優先の L0 の上限（既定 PRIORITY_RETEST_L0_MAX_PER_RUN）。 */
  maxL0PerRun?: number;
};

export type PriorityRetestSummary =
  | { skipped: "not_priced" | "no_db" | "no_table" }
  | {
      skipped: null;
      open: number;
      l0Ran: number;
      /** L0 を測ったが pass でなかった件数（l0_done にせず、次の回で測り直す）。 */
      l0NotPass: number;
      /** 全体の時間の上限を過ぎて、この回では L0・L1 を始めなかった件数（次の回へ）。 */
      deferred: number;
      /** runBatch を呼んだ回数（買えたかどうかは問わない）。 */
      l1Ran: number;
      /** 有料の試行の行が見つかって done にした件数。 */
      l1Bought: number;
      refused: number;
      expired: number;
      /** この回で expired か refused に閉じた申し込みの id（返金が要る）。 */
      refundNeeded: string[];
      late: string[];
    };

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
        -- 2026-12-09 監査 4 回目: 15 分を過ぎた予約（受け口が予約の後に落ちた行）は開いた行に数えない（受け口が閉じてから入れる）。
        AND NOT (payment_ref LIKE ${PRIORITY_RETEST_RESERVED_PREFIX + "%"} AND requested_at < now() - make_interval(secs => ${PRIORITY_RETEST_RESERVATION_STALE_MS / 1000}))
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

/** settle の前に入れる予約の行の payment_ref の頭（reserved:<from>:<nonce>）。毎時の回はこの行を測らない。 */
export const PRIORITY_RETEST_RESERVED_PREFIX = "reserved:";
/** これより古い予約は settle の後に書けなかった（または消せなかった）行。毎時の回が refused で閉じる。settle は 38 秒で打ち切る。 */
export const PRIORITY_RETEST_RESERVATION_STALE_MS = 15 * 60 * 1000;

/** 予約の payment_ref。支払いの署名の from（小文字）と nonce で、運営者が鎖の上で使われたかを確かめられる。 */
export function priorityRetestReservationRef(from: string, nonce: string): string {
  return `${PRIORITY_RETEST_RESERVED_PREFIX}${from.toLowerCase()}:${nonce}`;
}

/**
 * settle の前に申し込みの行を予約で入れる（2026-12-09）。同じ (url, method) の開いた行（pending・l0_done）があれば
 * 部分一意索引 priority_retest_requests_open_uq で入らず "taken"（settle せずに 409）。索引がまだ無い DB では
 * ON CONFLICT の指定が通らずに投げる（呼び手は settle せずに 503。払わせてから二重になる形を作らない）。
 *
 * 予約を settle の前に入れる理由（settle の後に入れて一意違反で断る形を採らない理由）: 後に入れる形では、同時の 2 つ目は
 * settle が済んでから一意違反になり「払ったのに行が無い」になる。前に入れる形で起きうるのは「行があるのに払っていない」
 * だけで、その行は reserved: の印を持ち、毎時の回は測らず（金を使わず）、15 分で refused に閉じ、運営者は from と nonce で
 * 鎖の上の支払いの有無を確かめられる。
 */
/**
 * 申し込みの id を支払いの署名（from と nonce）から作る（2026-12-09 監査 5 回目）。主キーが同じ署名の 2 件目を、状態を問わず
 * DB の一意性で断つ（同時の申し込みでも、確定して payment_ref が tx に替わった後でも）。新しい列（DDL）を足さずに済む。
 * 鍵付きの HMAC なので、鎖の上の from と nonce からは id（状態を読む鍵）を作れない。形は UUID（版 8・RFC 9562 の自由形式）。
 */
export function priorityRetestSignatureId(from: string, nonce: string, secret: string): string {
  const h = createHmac("sha256", `vet402-priority-retest-id:${secret}`).update(`${from.toLowerCase()}:${nonce.toLowerCase()}`).digest("hex");
  const v = ((parseInt(h[16]!, 16) & 0x3) | 0x8).toString(16);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-${v}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/**
 * 同じ署名の先の申し込みの payment_ref（2026-12-09 監査 5 回目）。409 payment_already_used で、先の settle が不明だったか
 * （charged unknown・返金の対象）を払った人に伝えるのに使う。無ければ null。
 */
export async function priorityRetestPaymentRefOf(db: Exec, id: string): Promise<string | null> {
  const rows = rowsOf<{ payment_ref: string | null }>(await db.execute(sql`SELECT payment_ref FROM priority_retest_requests WHERE id = ${id}::uuid`));
  return rows[0]?.payment_ref ?? null;
}

function isUniqueViolation(err: unknown): boolean {
  for (let e: unknown = err, i = 0; e && i < 4; e = (e as { cause?: unknown }).cause, i++) {
    if ((e as { code?: unknown }).code === "23505") return true;
  }
  return false;
}

export async function reservePriorityRetest(
  db: Exec,
  row: PriorityRetestRow,
  reservationRef: string,
  unknownRef?: string,
): Promise<"reserved" | "taken" | "payment_used"> {
  // 2026-12-09 監査 4 回目: 同じ支払いの署名（from と nonce）の予約・不明の行が、状態を問わずもうあれば入れない
  // （別の掲載への同時の申し込みで 1 つの支払いが 2 件を買う形を、settle の前に断つ）。
  const otherRef = unknownRef ?? reservationRef;
  let inserted: unknown;
  try {
    inserted = await db.execute(sql`
      INSERT INTO priority_retest_requests (id, url, method, host, network, pay_to, requested_at, l0_due_at, l1_due_at, payment_ref, status)
      SELECT ${row.id}::uuid, ${row.url}, ${row.method}, ${row.host}, ${row.network}, ${row.payTo},
             ${row.requestedAt.toISOString()}::timestamptz, ${row.l0DueAt.toISOString()}::timestamptz, ${row.l1DueAt.toISOString()}::timestamptz,
             ${reservationRef}, 'pending'
      WHERE NOT EXISTS (SELECT 1 FROM priority_retest_requests WHERE payment_ref IN (${reservationRef}, ${otherRef}))
      ON CONFLICT (url, method) WHERE status IN ('pending', 'l0_done') DO NOTHING
      RETURNING id
    `);
  } catch (err) {
    // 同じ署名の id がもうある（主キー）。同時のもう 1 つは先の行の確定を待ってからここに来る。
    if (isUniqueViolation(err)) return "payment_used";
    throw err;
  }
  const rows = rowsOf<{ id: string }>(inserted as never);
  if (rows.length === 1) return "reserved";
  const used = rowsOf<{ n: string | number }>(
    await db.execute(sql`SELECT count(*) AS n FROM priority_retest_requests WHERE payment_ref IN (${reservationRef}, ${otherRef})`),
  );
  return Number(used[0]?.n ?? 0) > 0 ? "payment_used" : "taken";
}

/**
 * 受け口の頭で、この掲載の古くなった予約（15 分を過ぎた reserved:）だけを refused で閉じる（2026-12-09 監査 4 回目）。
 * 受け口が予約の後に落ちた行が、毎時の回まで最長 75 分その掲載を 409 で塞がないように。閉じた行は毎時の回で閉じた行と同じく
 * 払いの確かめられない refused として返金の一覧に出る。
 */
export async function closeStaleReservationFor(db: Exec, url: string, method: string, now: Date): Promise<void> {
  const cutoff = new Date(now.getTime() - PRIORITY_RETEST_RESERVATION_STALE_MS).toISOString();
  await db.execute(sql`
    UPDATE priority_retest_requests SET status = 'refused'
    WHERE url = ${url} AND method = ${method} AND status IN ('pending', 'l0_done')
      AND payment_ref LIKE ${PRIORITY_RETEST_RESERVED_PREFIX + "%"}
      AND requested_at < ${cutoff}::timestamptz
  `);
}

/** settle が断られた（お金は動いていない）: 予約を消す。予約の印がまだ付いた行だけ。 */
export async function releasePriorityRetestReservation(db: Exec, id: string, reservationRef: string): Promise<void> {
  await db.execute(sql`
    DELETE FROM priority_retest_requests
    WHERE id = ${id}::uuid AND payment_ref = ${reservationRef} AND status = 'pending'
  `);
}

/**
 * settle が済んだ: x402_overage_payments に支払いの 1 行を入れ、予約の payment_ref を tx に替える。1 つの SQL 文（neon-http は
 * 対話のトランザクションを持たない）。支払いの行は予約がまだあるときだけ入れる（2 つの表が食い違わない）。
 *   - "confirmed": 両方書けた
 *   - "reused": 同じ tx がもう別の申し込みを買っている（どちらも書かない。呼び手は予約を消して 409）
 *   - "reservation_missing": 予約が見つからない（どちらも書かない。支払いは済んでいるので、呼び手は tx をログに残して 500）
 */
export async function confirmPaidPriorityRetest(
  db: Exec,
  id: string,
  reservationRef: string,
  payment: PriorityRetestPayment,
): Promise<"confirmed" | "reused" | "reservation_missing"> {
  const rows = rowsOf<{ reserved: boolean; updated: string | number }>(
    await db.execute(sql`
      WITH held AS (
        SELECT id FROM priority_retest_requests WHERE id = ${id}::uuid AND payment_ref = ${reservationRef}
      ), claim AS (
        INSERT INTO x402_overage_payments (network, rail, payer, amount_atomic, tx, route, is_own_wallet)
        SELECT ${payment.network}, 'x402', ${payment.payer}, ${payment.amountAtomic}, ${payment.tx}, ${PRIORITY_RETEST_ROUTE}, ${payment.isOwnWallet}
        WHERE EXISTS (SELECT 1 FROM held)
        ON CONFLICT (tx) DO NOTHING
        RETURNING tx
      ), upd AS (
        UPDATE priority_retest_requests q SET payment_ref = claim.tx
        FROM claim
        WHERE q.id = ${id}::uuid AND q.payment_ref = ${reservationRef}
        RETURNING q.id
      )
      SELECT EXISTS (SELECT 1 FROM held) AS reserved, (SELECT count(*) FROM upd) AS updated
    `),
  );
  const r = rows[0];
  if (r && Number(r.updated) === 1) return "confirmed";
  if (r && r.reserved === true) return "reused";
  return "reservation_missing";
}

/**
 * settle の結果が分からない（2026-12-09 監査 5 回目で変えた）: 受けない。予約の payment_ref を unknown:<from>:<nonce> に替え、
 * その場で refused に閉じる（L1 を買わない＝vet402 のお金を使わない）。払われていれば返金の一覧に「払いの確かめられない行」として出て、
 * 運営者が鎖の上で nonce の tx を確かめ、その tx が別の申し込みの payment_ref でないことを確かめてから返す。
 * 1 つの署名で測り直しと返金の両方を得る形（使用済みの nonce への settle が不明で返る）を、受けないことで断つ。
 * 同じ ref の行がもうあれば（同じ署名の 2 回目）替えずに "reused"。予約が見つからなければ "reservation_missing"。
 */
export async function markUnknownPriorityRetest(
  db: Exec,
  id: string,
  reservationRef: string,
  paymentRef: string,
): Promise<"closed" | "reused" | "reservation_missing"> {
  const rows = rowsOf<{ reserved: boolean; updated: string | number }>(
    await db.execute(sql`
      WITH held AS (
        SELECT id FROM priority_retest_requests WHERE id = ${id}::uuid AND payment_ref = ${reservationRef}
      ), upd AS (
        UPDATE priority_retest_requests SET payment_ref = ${paymentRef}, status = 'refused'
        WHERE id = ${id}::uuid AND payment_ref = ${reservationRef}
          AND NOT EXISTS (SELECT 1 FROM priority_retest_requests WHERE payment_ref = ${paymentRef})
        RETURNING id
      )
      SELECT EXISTS (SELECT 1 FROM held) AS reserved, (SELECT count(*) FROM upd) AS updated
    `),
  );
  const r = rows[0];
  if (r && Number(r.updated) === 1) return "closed";
  if (r && r.reserved === true) return "reused";
  return "reservation_missing";
}

/** 予約のまま古くなった行を refused で閉じ、閉じた行を返す（毎時の回の頭で 1 回）。 */
async function closeStaleReservations(db: Exec, now: Date): Promise<PriorityRetestRow[]> {
  const cutoff = new Date(now.getTime() - PRIORITY_RETEST_RESERVATION_STALE_MS).toISOString();
  const rows = rowsOf<Record<string, unknown>>(
    await db.execute(sql`
      UPDATE priority_retest_requests SET status = 'refused'
      WHERE status IN ('pending', 'l0_done')
        AND payment_ref LIKE ${PRIORITY_RETEST_RESERVED_PREFIX + "%"}
        AND requested_at < ${cutoff}::timestamptz
      RETURNING id, url, method, host, network, pay_to, requested_at, l0_due_at, l1_due_at, l0_done_at, l1_done_at, status, payment_ref
    `),
  );
  return rows.map(rowOf);
}

/**
 * 返金の対象の一覧（scripts/priority-retest-refunds.ts・読むだけ）。expired と refused の申し込みと、払った財布・額（x402_overage_payments）。
 * 閉じた時刻の列は表に無い（足すのは DDL）。閉じた時刻は l1_due_at の後の最初の毎時の回（expired）か、それより前（refused）。
 */
export const PRIORITY_RETEST_REFUNDS_SQL = `
  SELECT q.id, q.status, q.host, q.url, q.method, q.requested_at, q.l0_done_at, q.l1_due_at, q.payment_ref,
         o.payer, o.amount_atomic, o.network AS payment_network, o.is_own_wallet
  FROM priority_retest_requests q
  LEFT JOIN x402_overage_payments o ON o.tx = q.payment_ref AND o.route = '${PRIORITY_RETEST_ROUTE}'
  WHERE q.status IN ('expired', 'refused')
  ORDER BY q.requested_at, q.id
`;

export type PriorityRetestRefundRow = {
  id: string;
  /** 払った財布。settle が済んだ行は x402_overage_payments.payer、分からない・予約のままの行は署名の from。 */
  payer: string | null;
  /** 返す額（USDC の 6 桁の基本単位）。settle が済んでいない行は値段（鎖の上で支払いを確かめてから返す）。 */
  amountAtomic: string;
  status: "expired" | "refused";
  /** 閉じた理由。 */
  reason: string;
  /** 支払いを鎖の上で確かめる必要があるか（payment_ref が unknown: か reserved:）。 */
  paymentConfirmed: boolean;
  paymentRef: string | null;
  requestedAt: string;
  l1DueAt: string;
  /** 閉じた時刻の列が無いので、申し込み時刻 + 7 日（閉じた時刻 + 7 日より早いか同じ。払った側に不利にならない締め切り）。 */
  refundBy: string;
  isOwnWallet: boolean;
};

export function priorityRetestRefundRow(r: Record<string, unknown>, priceAtomic: string): PriorityRetestRefundRow {
  const d = (v: unknown) => new Date(v as string);
  const ref = r.payment_ref === null || r.payment_ref === undefined ? null : String(r.payment_ref);
  const unconfirmed = ref === null || ref.startsWith("unknown:") || ref.startsWith(PRIORITY_RETEST_RESERVED_PREFIX);
  const fromRef = ref && unconfirmed ? (ref.split(":")[1] ?? null) : null;
  const status = String(r.status) as "expired" | "refused";
  const reason =
    status === "expired"
      ? r.l0_done_at === null || r.l0_done_at === undefined
        ? "no L0 by l1_due_at"
        : "no paid L1 attempt by l1_due_at"
      : ref !== null && ref.startsWith(PRIORITY_RETEST_RESERVED_PREFIX)
        ? "payment not confirmed after settle (stale reservation)"
        : ref !== null && ref.startsWith("unknown:")
          ? "settle result unknown, not measured: find the nonce's tx on chain and check that tx is not another request's payment_ref before returning"
          : "listing left the catalog after payment";
  const requestedAt = d(r.requested_at);
  return {
    id: String(r.id),
    payer: r.payer === null || r.payer === undefined ? fromRef : String(r.payer),
    amountAtomic: r.amount_atomic === null || r.amount_atomic === undefined ? priceAtomic : String(r.amount_atomic),
    status,
    reason,
    paymentConfirmed: !unconfirmed && r.amount_atomic !== null && r.amount_atomic !== undefined,
    paymentRef: ref,
    requestedAt: requestedAt.toISOString(),
    l1DueAt: d(r.l1_due_at).toISOString(),
    refundBy: new Date(requestedAt.getTime() + PRIORITY_RETEST_REFUND_WITHIN_MS).toISOString(),
    isOwnWallet: r.is_own_wallet === true,
  };
}

/**
 * 申し込みの状態（GET /api/v1/sellers/priority-retest?id=・2026-12-09 監査）。id（支払いの署名とサーバーの鍵から作る HMAC の UUID・鍵なしでは作れない）を知っている人だけが読む前提で、
 * 払い手・tx・payment_ref の中身は返さない。
 *   - closed_at: 閉じた時刻の列は表に無い（足すのは DDL）。done は根拠の購入の時刻（l1_done_at）、それ以外は null
 *   - refund_by: expired・refused のときだけ。申し込み時刻 + 7 日（閉じた時刻 + 7 日より早いか同じ。払った側に不利にならない）
 *   - evidence_purchase_id: done の根拠の購入（この申し込みのために買った有料の試行）の id。無ければ null
 *   - payment: settled（tx で確かめた）・unknown（settle の結果が分からない）・reserved（settle の前の予約のまま）
 */
export type PriorityRetestStatusBody = {
  id: string;
  url: string;
  method: string;
  status: PriorityRetestRow["status"];
  requested_at: string;
  l0_due_at: string;
  l1_due_at: string;
  l0_done_at: string | null;
  closed_at: string | null;
  refund_by: string | null;
  evidence_purchase_id: string | null;
  payment: "settled" | "unknown" | "reserved";
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function isPriorityRetestId(id: string): boolean {
  return UUID_RE.test(id);
}

export function priorityRetestStatusBody(r: Record<string, unknown>): PriorityRetestStatusBody {
  const iso = (v: unknown) => (v === null || v === undefined ? null : new Date(v as string).toISOString());
  const status = String(r.status) as PriorityRetestRow["status"];
  const requestedAt = new Date(r.requested_at as string);
  const ref = r.payment_ref === null || r.payment_ref === undefined ? null : String(r.payment_ref);
  return {
    id: String(r.id),
    url: String(r.url),
    method: String(r.method),
    status,
    requested_at: requestedAt.toISOString(),
    l0_due_at: iso(r.l0_due_at)!,
    l1_due_at: iso(r.l1_due_at)!,
    l0_done_at: iso(r.l0_done_at),
    closed_at: status === "done" ? iso(r.l1_done_at) : null,
    refund_by: priorityRetestNeedsRefund(status) ? new Date(requestedAt.getTime() + PRIORITY_RETEST_REFUND_WITHIN_MS).toISOString() : null,
    evidence_purchase_id: r.l1_purchase_id === null || r.l1_purchase_id === undefined ? null : String(r.l1_purchase_id),
    payment: ref !== null && ref.startsWith(PRIORITY_RETEST_RESERVED_PREFIX) ? "reserved" : priorityRetestPaymentConfirmed(ref) ? "settled" : "unknown",
  };
}

/** 申し込み 1 件の状態。無ければ null（表が無いときも null）。 */
export async function readPriorityRetestStatus(db: Exec, id: string): Promise<PriorityRetestStatusBody | null> {
  if (!isPriorityRetestId(id)) return null;
  try {
    const r = rowsOf<Record<string, unknown>>(
      await db.execute(sql`
        SELECT id, url, method, status, requested_at, l0_due_at, l1_due_at, l0_done_at, l1_done_at, l1_purchase_id, payment_ref
        FROM priority_retest_requests WHERE id = ${id}::uuid
      `),
    )[0];
    return r ? priorityRetestStatusBody(r) : null;
  } catch (error) {
    if (isMissingSchemaError(error)) return null;
    throw error;
  }
}

export type PaidAttempt = { id: string; attemptedAt: Date };

/**
 * この申し込みのために買った有料の試行の最初の 1 行（2026-12-09 監査で絞った）。条件は全部:
 *   - raw_response_meta.priorityRetestId がこの申し込みの id（runL1Batch が priorityRetestRequestId の回の行にだけ付ける。
 *     予約の行から付いていて、後の更新は jsonb の継ぎ足しなので消えない）
 *   - 盲検でない（blind_until IS NULL。優先測り直しの購入は盲検の標本に入れないので、盲検の行はこの申し込みの購入ではない）
 *   - 売り手の結果に数える有料の試行（PAID_ATTEMPT_STATUSES）。budget_denied・halted・in_flight・request_error などは数えない
 *   - その掲載（URL と method が同じ x402_endpoints）で、申し込みの後
 * 毎日のバッチの購入・盲検の購入・別の申し込みの購入では済みにしない。無ければ null。
 */
export async function paidAttemptSince(db: Exec, row: PriorityRetestRow): Promise<PaidAttempt | null> {
  const statuses = sql.join(PAID_ATTEMPT_STATUSES.map((st) => sql`${st}`), sql`, `);
  const rows = rowsOf<{ id: string; attempted_at: string | Date }>(
    await db.execute(sql`
      SELECT p.id, p.attempted_at
      FROM x402_l1_purchases p
      -- blind-allow: blind rows are excluded right here (blind_until IS NULL); only the id and time of this request's own purchase feed the request status
      JOIN x402_endpoints e ON e.id = p.endpoint_id
      WHERE e.resource_url = ${row.url}
        AND upper(coalesce(nullif(e.method, ''), 'GET')) = ${row.method}
        AND p.status IN (${statuses})
        AND p.raw_response_meta->>'priorityRetestId' = ${row.id}
        AND p.blind_until IS NULL
        AND p.attempted_at >= ${row.requestedAt.toISOString()}::timestamptz
      ORDER BY p.attempted_at
      LIMIT 1
    `),
  );
  const r = rows[0];
  return r ? { id: String(r.id), attemptedAt: new Date(r.attempted_at) } : null;
}

async function markDone(db: Exec, row: PriorityRetestRow, attempt: PaidAttempt): Promise<void> {
  await db.execute(sql`
    UPDATE priority_retest_requests
    SET l1_done_at = ${attempt.attemptedAt.toISOString()}::timestamptz, l1_purchase_id = ${attempt.id}::uuid, status = 'done'
    WHERE id = ${row.id} AND status IN ('pending', 'l0_done')
  `);
}

/** 払われた申し込みを返金が要る状態で閉じる。閉じたのがこの回なら運営者向けに 1 行出して true。返金は実行しない。 */
async function closeForRefund(db: Exec, row: PriorityRetestRow, status: "expired" | "refused", reason: string): Promise<boolean> {
  const closed = rowsOf<{ id: string }>(
    await db.execute(sql`
      UPDATE priority_retest_requests SET status = ${status}
      WHERE id = ${row.id} AND status IN ('pending', 'l0_done')
      RETURNING id
    `),
  );
  if (closed.length === 0) return false;
  logServerErrorSafe(
    PRIORITY_RETEST_REFUND_LOG_TAG,
    `refund needed: priority re-measure ${row.id} closed as ${status} (${reason}) host ${row.host} payment_ref ${row.paymentRef ?? "unknown"} requested_at ${row.requestedAt.toISOString()}`,
  );
  return true;
}

/** L0 の測り先を目録の行から読む（毎時の L0 と同じ材料: 宣言の受け取り先・網・額・資産）。無ければ null。 */
async function loadProbeTargetFrom(db: Exec, endpointId: string): Promise<Parameters<typeof probeEndpoint>[0] | null> {
  const r = rowsOf<Record<string, unknown>>(
    await db.execute(sql`
      SELECT resource_url, method, pay_to, network, price_amount, price_asset
      FROM x402_endpoints WHERE id = ${endpointId}::uuid
    `),
  )[0];
  if (!r || typeof r.resource_url !== "string") return null;
  const str = (v: unknown) => (typeof v === "string" ? v : null);
  return {
    resourceUrl: r.resource_url,
    method: str(r.method),
    payTo: str(r.pay_to),
    network: str(r.network),
    priceAmount: str(r.price_amount),
    priceAsset: str(r.price_asset),
  } as Parameters<typeof probeEndpoint>[0];
}

/** L0 の結果を毎時の L0 と同じ書き方（insertProbeWithTransition）で x402_l0_probes に書く。申し込みの id を印に残す。 */
async function writeProbeRow(db: Exec, endpointId: string, result: ProbeResult, requestId: string): Promise<void> {
  const { insertProbeWithTransition } = await import("./probe-transition");
  await insertProbeWithTransition(db as unknown as ProbeWriterDb, {
    endpointId,
    method: result.method,
    verdict: result.verdict,
    dialect: result.dialect,
    httpStatus: result.httpStatus,
    has402Challenge: result.has402Challenge,
    acceptsValid: result.acceptsValid,
    priceConsistent: result.priceConsistent,
    metadataConsistent: result.metadataConsistent,
    latencyMs: result.latencyMs,
    failReason: result.failReason,
    rawResponseMeta: { ...(result.rawResponseMeta ?? {}), trigger: "priority_retest", priorityRetestId: requestId },
  });
  const { invalidateDecisionCache } = await import("@/lib/decision/cache");
  invalidateDecisionCache(endpointId);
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
  const loadTarget = deps.loadProbeTarget ?? ((id: string) => loadProbeTargetFrom(db, id));
  const writeProbe = deps.writeProbe ?? ((id: string, result: ProbeResult, requestId: string) => writeProbeRow(db, id, result, requestId));
  const nowMs = deps.nowMs ?? Date.now;
  const started = nowMs();
  const budgetMs = deps.runBudgetMs ?? PRIORITY_RETEST_RUN_BUDGET_MS;
  /** 全体の時間の上限を過ぎたか。過ぎたら新しい L0・L1（外への要求）を始めない。閉じる・済みにするのは DB だけなので続ける。 */
  const outOfTime = () => nowMs() - started >= budgetMs;
  let l0Ran = 0;
  let l0NotPass = 0;
  let deferred = 0;
  let l1Ran = 0;
  let l1Bought = 0;
  let refused = 0;
  let expired = 0;
  const refundNeeded: string[] = [];
  const late: string[] = [];
  const close = async (row: PriorityRetestRow, status: "expired" | "refused", reason: string) => {
    if (!(await closeForRefund(db, row, status, reason))) return;
    if (status === "expired") expired++;
    else refused++;
    refundNeeded.push(row.id);
  };
  // settle の後に書けなかった（または消せなかった）予約。測らずに refused で閉じ、運営者が from と nonce で鎖の上の支払いを確かめる。
  for (const stale of await closeStaleReservations(db, now())) {
    logServerErrorSafe(
      PRIORITY_RETEST_REFUND_LOG_TAG,
      `refund check: priority re-measure ${stale.id} closed as refused (payment_unconfirmed) host ${stale.host} payment_ref ${stale.paymentRef ?? "unknown"} requested_at ${stale.requestedAt.toISOString()}`,
    );
    refused++;
    refundNeeded.push(stale.id);
  }
  for (const row of open) {
    const at = now();
    const step = planPriorityRetest(row, at);
    if (step.l0Late || step.l1Late) late.push(row.id);
    const pastL1Due = at > row.l1DueAt;
    if (step.l0) {
      if (pastL1Due) {
        await close(row, "expired", "no_l0_by_l1_due");
        continue;
      }
      const endpointId = await resolve(row);
      if (!endpointId) {
        await close(row, "refused", "not_in_catalog");
        continue;
      }
      if (outOfTime() || l0Ran >= (deps.maxL0PerRun ?? PRIORITY_RETEST_L0_MAX_PER_RUN)) {
        deferred++;
        continue;
      }
      // 測った L0 は毎時の L0 と同じ表に書く（L1 の回はこの行を最新の L0 として読む）。pass のときだけ l0_done。
      // pass でない・測れない・書けないときは pending のまま次の回で測り直す（l1_due_at までに pass が無ければ expired で返金）。
      let passed = false;
      try {
        const target = await loadTarget(endpointId);
        if (target) {
          const result = await probe(target);
          const pass = result.verdict === "pass";
          // 2026-12-09 監査 6 回目の証明: 優先の L0 は pass も fail も x402_l0_probes に書かない。fail を書けば、競合が
          // 公開の時刻だけ相手を落として BLOCK にできる。pass だけ書けば、払った人が毎時測り直して判定を良い側にだけ
          // 動かせる（Paying does not buy a better verdict に反する）。この L0 は買うかどうかの関門だけに使う。
          // writeProbe は使わない（依存は試験の互換のために残す）。
          void writeProbe;
          // 2026-12-09 監査 6 回目: 優先の L0 は pass だけを L0 の表に書く。だれでも払えて毎時の時刻も公開なので、
          // 競合がその時刻だけ相手を落とせば、fail を 2 回続けて書かせて BLOCK（l0_fail）にできる。fail は判定に入れない
          // （毎時の L0 の回が、ふだんどおり独立の時刻で測る）。
          passed = pass;
        }
      } catch (error) {
        logServerErrorSafe("priority-retest.l0", error);
      }
      l0Ran++;
      if (!passed) {
        l0NotPass++;
        await db.execute(sql`UPDATE priority_retest_requests SET l0_due_at = now() + interval '1 hour' WHERE id = ${row.id} AND status = 'pending'`);
        continue;
      }
      await db.execute(sql`UPDATE priority_retest_requests SET l0_done_at = now(), status = 'l0_done' WHERE id = ${row.id} AND status = 'pending'`);
      continue; // L1 は次の回（L0 の結果を読んでから）。毎時なので 24 時間の内に十分回る。
    }
    if (!step.l1) continue;
    // この申し込みの id が付いた有料の試行が既にあれば、それで済み（毎日のバッチの購入では済みにしない）（同じ掲載を二重に買わない）。
    const already = await paidAttemptSince(db, row);
    if (already) {
      await markDone(db, row, already);
      l1Bought++;
      continue;
    }
    if (pastL1Due) {
      await close(row, "expired", "no_paid_attempt_by_l1_due");
      continue;
    }
    if (l1Ran >= maxL1) continue;
    if (outOfTime()) {
      deferred++;
      continue;
    }
    const endpointId = await resolve(row);
    if (!endpointId) {
      await close(row, "refused", "not_in_catalog");
      continue;
    }
    // 買う回は表の最新の L0 を見ない（l1-runner の ignoreLatestL0Verdict）。代わりに、この申し込みの L0 が pass した後に
    // 定時の L0 が fail を記録していたら買わず、L0 からやり直す（pending へ戻す。l1_due_at までに pass が無ければ expired）。
    const newerFail = rowsOf<{ n: number | string }>(
      await db.execute(sql`
        SELECT count(*) AS n FROM x402_l0_probes
        WHERE endpoint_id = ${endpointId}::uuid AND probed_at > ${(row.l0DoneAt ?? row.requestedAt).toISOString()}::timestamptz AND verdict <> 'pass'`),
    )[0];
    if (Number(newerFail?.n ?? 0) > 0) {
      await db.execute(sql`UPDATE priority_retest_requests SET status = 'pending', l0_done_at = NULL, l0_due_at = now() WHERE id = ${row.id} AND status = 'l0_done'`);
      continue;
    }
    // priorityRetestRequestId（2026-12-09）: 直近に買った掲載でもスイープ窓で外さず、この申し込み 1 件に 1 回だけ買う。
    // 予算・1 件の上限・売り手の上限・停止スイッチは毎日のバッチと同じ。盲検の標本には入れない（公開の User-Agent で買う）。
    // 2026-12-09 監査 4 回目: 1 回の cron の残りの時間を、購入の枠（既定 210 秒）として渡す（maxDuration 300 を越えない）。
    const remainingMs = Math.max(1_000, budgetMs - (nowMs() - started));
    await runBatch({ onlyEndpointId: endpointId, limit: 1, timeoutMs: L1_REQUEST_TIMEOUT_MS, priorityRetestRequestId: row.id, batchBudgetMs: remainingMs });
    l1Ran++;
    // 予算・停止スイッチ・売り手の上限で署名しなかった回は有料の試行の行が無い。l0_done のまま次の回で買い直す。
    const bought = await paidAttemptSince(db, row);
    if (bought) {
      await markDone(db, row, bought);
      l1Bought++;
    }
  }
  return { skipped: null, open: open.length, l0Ran, l0NotPass, deferred, l1Ran, l1Bought, refused, expired, refundNeeded, late };
}
