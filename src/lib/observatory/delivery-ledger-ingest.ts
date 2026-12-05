// ============================================================
// vet402-solana の公開データの台帳（data/records/<日付>/obs_*.json・署名つき x402-observation 記録）を
// Observatory L1 台帳（x402_l1_purchases）へ写す（2026-12-06）。手本は evm-lane-ingest.ts / keeta-lane-ingest.ts。
//
// なぜ: 台帳には vet402 が実際に払った記録があるのに、本番の目録（x402_endpoints）に無い URL は /check が
// not_in_catalog を返し、判定に使えなかった（api.xona-agent.com/token/pumpfun-trending は 9/28〜12/04 に
// 119 回払って全部 HTTP 500 なのに BLOCK にならない）。
//
// 写すのは「同じ canonical URL と method の行が、他の source に 1 つも無い」URL の記録だけ（目録にある売り手の
// 判定は変えない）。写した出品は source = vet402_delivery_ledger で、目録の一覧・L0/L1 の候補・公開の掲載数
// （notSellerRetestRequestSourceSql）からも、公開の L1 総数（notDeliveryLedgerPurchaseSql）からも外れる。
// 売り手ごとの判定（decide の facts・/check・記録頁・purchases API）には入る。
//
// 1 記録 → 1 行の写し方（L1 ランナーが同じ状況で書く値に合わせる）:
//   status            settled（台帳は決済した支払いにしか記録を作らない。paymentSettled が true でなければ写さない）
//   http_status_paid  verdict.checks.httpStatus（無ければ response.status）
//   payload_non_empty verdict.checks.bodyNonEmpty（記録が無ければ NULL のまま。delivered の述語は NULL を「空でない」と読む）
//   tx_hash / payer / pay_to / asset / amount_units  payment の各値（EVM の 16 進だけ小文字。Solana の base58 はそのまま）
//   settlement_verified  true・理由は delivery_ledger_public_record
//   raw_response_meta    元の記録 id（obs_…）・台帳の印・判定コード・出どころ（dataset と row）・送った入力の記録
//
// 送った入力の記録（帰属の (d)・fix-modes.ts inputEvidenceOf）: 記録だけでは要求の URL（クエリ）が分からない
// （resourceUrl はクエリを落とした形）。記録の source（dataset・row）が指す公開データの行に requestUrl があり、
// それがクエリの無い resourceUrl と同じときだけ requestQuery = "empty"（L1 ランナーが宣言の無い出品に書く値）、
// GET なら requestBody = "none"（同上）を書く。行が読めない・クエリが付いていた・POST の行は書かない
// （記録なし＝input_unrecorded。売り手の側に数えない）。推測で埋めない。
//
// 冪等: (network, lower(tx_hash))。method の無い記録（Tempo の MPP 記録）は resource_id が作れないので写さない。
// ============================================================
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { sql } from "drizzle-orm";
import { canonicalUrl, endpointHash, payeeId, resourceId, resourceIdAliases } from "@/lib/ids/canonical";
import { x402Endpoints, x402L1Purchases } from "@/lib/db/schema";
import { normalizeResourceKey } from "./catalog-source";
import { toCaip2 } from "./chains";
import {
  DELIVERY_LEDGER_ENDPOINT_SOURCE,
  DELIVERY_LEDGER_MATCHED_BY,
  DELIVERY_LEDGER_VERIFY_REASON,
} from "./delivery-ledger-source";

export { DELIVERY_LEDGER_ENDPOINT_SOURCE, DELIVERY_LEDGER_MATCHED_BY, DELIVERY_LEDGER_VERIFY_REASON };

/** vet402-solana src/receipt/types.ts の OBSERVATION_TYPE。 */
export const LEDGER_OBSERVATION_TYPE = "x402-observation";

type Db = NonNullable<ReturnType<typeof import("@/lib/db/client").getDb>>;

/** 写しに使う部分だけ（vet402-solana src/receipt/types.ts の Observation の部分集合）。 */
export type LedgerObservation = {
  type: string;
  version: number;
  id: string;
  observer?: { id?: string; address?: string; sequence?: number };
  issuedAt?: number;
  verdict: {
    code: string;
    reason?: string;
    checks: {
      paymentSettled: boolean;
      httpStatus: number | null;
      bodyNonEmpty: boolean | null;
      declaredFormatMatched?: boolean | null;
    };
  };
  resourceUrl: string;
  payment: {
    network: string;
    scheme?: string;
    transaction: string | null;
    payer: string;
    payTo: string;
    asset: string;
    amount: string;
    decimals?: number;
    assetSymbol?: string;
  };
  request: { method: string | null; ts: string | null };
  response?: { status?: number | null; contentType?: string | null; receivedAt?: string | null };
  source?: { dataset?: string; row?: string };
  anchor?: { status?: string; tx?: string; day?: string } | null;
};

export type LedgerRecordFile = { path: string; obs: LedgerObservation };

export type LedgerLoadProblem = { path: string; reason: string };

export type LedgerLoadResult = {
  records: LedgerRecordFile[];
  /** JSON として読めない記録。 */
  unreadable: LedgerLoadProblem[];
  /** 読めたが形が違う記録（type・必須の欄）。 */
  malformed: LedgerLoadProblem[];
};

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === "string" && v !== "";

/** 記録の形を確かめる。違えば理由の文字列、合えば null。 */
export function ledgerObservationProblem(v: unknown): string | null {
  if (!isObj(v)) return "not an object";
  if (v.type !== LEDGER_OBSERVATION_TYPE) return `type is ${JSON.stringify(v.type)}`;
  if (!isStr(v.id) || !/^obs_/.test(v.id)) return "id missing";
  if (!isStr(v.resourceUrl)) return "resourceUrl missing";
  const verdict = v.verdict;
  if (!isObj(verdict) || !isStr(verdict.code) || !isObj(verdict.checks)) return "verdict missing";
  if (typeof verdict.checks.paymentSettled !== "boolean") return "verdict.checks.paymentSettled missing";
  const pay = v.payment;
  if (!isObj(pay)) return "payment missing";
  for (const k of ["network", "payer", "payTo", "asset", "amount"] as const) {
    if (!isStr(pay[k])) return `payment.${k} missing`;
  }
  if (!/^[0-9]{1,30}$/.test(String(pay.amount))) return "payment.amount is not an integer";
  if (!isObj(v.request)) return "request missing";
  return null;
}

function walkRecordFiles(dir: string): string[] {
  const out: string[] = [];
  for (const day of readdirSync(dir).sort()) {
    const full = join(dir, day);
    if (!statSync(full).isDirectory()) continue;
    for (const name of readdirSync(full).sort()) {
      if (name.startsWith("obs_") && name.endsWith(".json")) out.push(join(full, name));
    }
  }
  return out;
}

/** <dir>/<日付>/obs_*.json を全部読む。読めない・形の違う記録は数えて返し、止めない。 */
export function loadLedgerRecords(dir: string): LedgerLoadResult {
  const res: LedgerLoadResult = { records: [], unreadable: [], malformed: [] };
  for (const path of walkRecordFiles(dir)) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(path, "utf8"));
    } catch (e) {
      res.unreadable.push({ path, reason: e instanceof Error ? e.message.slice(0, 200) : "unreadable" });
      continue;
    }
    const problem = ledgerObservationProblem(parsed);
    if (problem) {
      res.malformed.push({ path, reason: problem });
      continue;
    }
    res.records.push({ path, obs: parsed as LedgerObservation });
  }
  return res;
}

// ------------------------------------------------------------
// 記録の source（dataset・row）が指す公開データの行から、送った要求の URL を読む。
// ------------------------------------------------------------

/** dataset 名 → data/ の下のファイル（vet402-solana scripts/build-receipts.ts の出どころ）。知らない名前は null。 */
export function ledgerDatasetFile(dataDir: string, dataset: string): string | null {
  let m = /^remeasure-(solana|tempo)-(\d{4}-\d{2}-\d{2})$/.exec(dataset);
  if (m) return join(dataDir, "remeasure", `${m[1]}-${m[2]}.json`);
  m = /^solana-census-(\d{4}-\d{2}-\d{2})$/.exec(dataset);
  if (m) return join(dataDir, "solana", `census-${m[1]}.json`);
  if (/^base-purchases-\d{4}-\d{2}-\d{2}$/.test(dataset)) return join(dataDir, "base", "purchases.jsonl");
  return null;
}

type DatasetRow = { url?: unknown; resource?: unknown; requestUrl?: unknown };

/** 読んだ dataset の行（ファイルごとに 1 回だけ読む）。 */
export class LedgerDatasetReader {
  private cache = new Map<string, { rows: DatasetRow[] } | { lines: string[] } | null>();
  constructor(private readonly dataDir: string) {}

  private load(file: string): { rows: DatasetRow[] } | { lines: string[] } | null {
    if (this.cache.has(file)) return this.cache.get(file)!;
    let v: { rows: DatasetRow[] } | { lines: string[] } | null = null;
    try {
      if (existsSync(file)) {
        const text = readFileSync(file, "utf8");
        if (file.endsWith(".jsonl")) v = { lines: text.split("\n") };
        else {
          const parsed = JSON.parse(text) as { rows?: unknown };
          v = Array.isArray(parsed.rows) ? { rows: parsed.rows as DatasetRow[] } : null;
        }
      }
    } catch {
      v = null;
    }
    this.cache.set(file, v);
    return v;
  }

  /** 記録の source が指す行。読めない・指す先が無ければ null。 */
  rowOf(source: LedgerObservation["source"]): DatasetRow | null {
    if (!source || !isStr(source.dataset) || !isStr(source.row)) return null;
    const file = ledgerDatasetFile(this.dataDir, source.dataset);
    if (!file) return null;
    const data = this.load(file);
    if (!data) return null;
    if ("rows" in data) {
      const m = /^rows\[(\d+)\]$/.exec(source.row);
      if (!m) return null;
      const row = data.rows[Number(m[1])];
      return isObj(row) ? (row as DatasetRow) : null;
    }
    const m = /^line (\d+)$/.exec(source.row);
    if (!m) return null;
    const line = data.lines[Number(m[1]) - 1];
    if (!line) return null;
    try {
      const row = JSON.parse(line) as unknown;
      return isObj(row) ? (row as DatasetRow) : null;
    } catch {
      return null;
    }
  }
}

export type RequestUrlEvidence =
  /** 公開データの行の requestUrl が、クエリの無い resourceUrl と同じ（クエリを足していない）。 */
  | "dataset_request_url_bare"
  /** 行の requestUrl にクエリが付いていた（足した理由が記録から分からない）。 */
  | "dataset_request_url_has_query"
  /** 行が無い・行の URL が記録の resourceUrl と違う・requestUrl が無い。 */
  | "dataset_row_unavailable";

/** 記録の要求の URL の証拠（帰属の (d) に使う）。 */
export function requestUrlEvidenceOf(obs: LedgerObservation, row: DatasetRow | null): RequestUrlEvidence {
  if (!row) return "dataset_row_unavailable";
  const rowUrl = isStr(row.url) ? row.url : isStr(row.resource) ? row.resource : null;
  if (!rowUrl || rowUrl !== obs.resourceUrl) return "dataset_row_unavailable";
  const requestUrl = isStr(row.requestUrl) ? row.requestUrl : isStr(row.resource) ? row.resource : null;
  if (!requestUrl) return "dataset_row_unavailable";
  let u: URL;
  try {
    u = new URL(requestUrl);
  } catch {
    return "dataset_row_unavailable";
  }
  if (u.search !== "" || u.hash !== "") return "dataset_request_url_has_query";
  return `${u.protocol}//${u.host}${u.pathname}` === obs.resourceUrl ? "dataset_request_url_bare" : "dataset_row_unavailable";
}

// ------------------------------------------------------------
// 1 記録 → 1 行（純関数・DB 無し）。
// ------------------------------------------------------------

export type LedgerSkipReason =
  | "method_not_recorded"
  | "method_not_supported"
  | "payment_not_settled"
  | "transaction_missing"
  | "url_not_https"
  | "attempted_at_missing";

export type LedgerPurchaseRow = {
  method: "GET" | "POST";
  network: string;
  resourceUrl: string;
  canonicalUrl: string;
  resourceKey: string;
  resourceId: string;
  attemptedAt: Date;
  attemptedAtSource: "request.ts" | "response.receivedAt" | "issuedAt";
  values: {
    status: "settled";
    network: string;
    asset: string;
    payTo: string;
    amountUnits: string;
    spentUnits: string;
    payer: string;
    txHash: string;
    authNonce: null;
    httpStatusPaid: number | null;
    latencyMs: null;
    payloadNonEmpty: boolean | null;
    contentTypeMatch: null;
    l2Schema: "no_declaration";
    rawResponseMeta: Record<string, unknown>;
    settlementVerified: true;
    settlementVerifiedAt: Date;
    settlementVerifyReason: string;
  };
};

function addrOf(network: string, a: string): string {
  return network.startsWith("eip155:") ? a.toLowerCase() : a;
}

function attemptedAtOf(obs: LedgerObservation): { at: Date; source: LedgerPurchaseRow["attemptedAtSource"] } | null {
  const tryIso = (v: unknown): Date | null => {
    if (!isStr(v)) return null;
    const t = Date.parse(v);
    return Number.isFinite(t) ? new Date(t) : null;
  };
  const ts = tryIso(obs.request?.ts);
  if (ts) return { at: ts, source: "request.ts" };
  const rec = tryIso(obs.response?.receivedAt);
  if (rec) return { at: rec, source: "response.receivedAt" };
  if (typeof obs.issuedAt === "number" && Number.isFinite(obs.issuedAt) && obs.issuedAt > 0) {
    return { at: new Date(obs.issuedAt * 1000), source: "issuedAt" };
  }
  return null;
}

export function mapLedgerPurchase(
  obs: LedgerObservation,
  evidence: RequestUrlEvidence,
): { ok: true; row: LedgerPurchaseRow } | { ok: false; reason: LedgerSkipReason } {
  const rawMethod = obs.request?.method;
  if (rawMethod === null || rawMethod === undefined || rawMethod === "") return { ok: false, reason: "method_not_recorded" };
  const method = rawMethod.toUpperCase();
  if (method !== "GET" && method !== "POST") return { ok: false, reason: "method_not_supported" };
  if (obs.verdict.checks.paymentSettled !== true) return { ok: false, reason: "payment_not_settled" };
  const tx = obs.payment.transaction;
  if (!isStr(tx)) return { ok: false, reason: "transaction_missing" };
  const c = canonicalUrl(obs.resourceUrl);
  if (!c) return { ok: false, reason: "url_not_https" };
  const when = attemptedAtOf(obs);
  if (!when) return { ok: false, reason: "attempted_at_missing" };

  const network = toCaip2(obs.payment.network) ?? obs.payment.network;
  const http = typeof obs.verdict.checks.httpStatus === "number" ? obs.verdict.checks.httpStatus : typeof obs.response?.status === "number" ? obs.response.status : null;
  const body = obs.verdict.checks.bodyNonEmpty;
  const bare = evidence === "dataset_request_url_bare";
  const contentType = isStr(obs.response?.contentType) ? obs.response!.contentType!.slice(0, 120) : null;

  const rawResponseMeta: Record<string, unknown> = {
    deliveryLedgerIngest: true,
    ledgerRecordId: obs.id,
    ledgerVerdictCode: obs.verdict.code,
    ledgerVerdictReason: isStr(obs.verdict.reason) ? obs.verdict.reason.slice(0, 300) : null,
    ledgerObserver: obs.observer?.id ?? null,
    ledgerSource: obs.source ? { dataset: obs.source.dataset ?? null, row: obs.source.row ?? null } : null,
    ledgerAnchorTx: obs.anchor && isStr(obs.anchor.tx) ? obs.anchor.tx : null,
    ledgerScheme: obs.payment.scheme ?? null,
    attemptedAtSource: when.source,
    requestUrlEvidence: evidence,
    ...(contentType ? { contentType } : {}),
    // 帰属の (d)。書くのは公開データの行で確かめられたときだけ（上の冒頭の注記）。
    ...(bare ? { requestQuery: "empty" } : {}),
    ...(bare && method === "GET" ? { requestBody: "none" } : {}),
    dedupeKey: tx,
    lateSettlement: { source: "chain_read", txHash: tx, linkedAt: when.at.toISOString(), matchedBy: DELIVERY_LEDGER_MATCHED_BY },
  };

  return {
    ok: true,
    row: {
      method,
      network,
      resourceUrl: obs.resourceUrl,
      canonicalUrl: c.url,
      resourceKey: normalizeResourceKey(obs.resourceUrl),
      resourceId: resourceId(method, obs.resourceUrl),
      attemptedAt: when.at,
      attemptedAtSource: when.source,
      values: {
        status: "settled",
        network,
        asset: addrOf(network, obs.payment.asset),
        payTo: addrOf(network, obs.payment.payTo),
        amountUnits: obs.payment.amount,
        spentUnits: obs.payment.amount,
        payer: addrOf(network, obs.payment.payer),
        txHash: tx,
        authNonce: null,
        httpStatusPaid: http,
        latencyMs: null,
        payloadNonEmpty: typeof body === "boolean" ? body : null,
        contentTypeMatch: null,
        l2Schema: "no_declaration",
        rawResponseMeta,
        settlementVerified: true,
        settlementVerifiedAt: when.at,
        settlementVerifyReason: DELIVERY_LEDGER_VERIFY_REASON,
      },
    },
  };
}

// ------------------------------------------------------------
// 計画（どの URL を写すか）と書き込み。
// ------------------------------------------------------------

export type LedgerUrlGroup = {
  key: string;
  method: "GET" | "POST";
  canonicalUrl: string;
  resourceUrl: string;
  rows: LedgerPurchaseRow[];
};

export type LedgerPlanInput = {
  records: readonly LedgerRecordFile[];
  dataDir: string;
  /** --url: この URL（canonical で比べる）だけ。 */
  onlyUrl?: string | null;
};

export type LedgerPlanned = {
  groups: LedgerUrlGroup[];
  skipped: Record<LedgerSkipReason, number>;
  requestUrlEvidence: Record<RequestUrlEvidence, number>;
  filteredOutByUrl: number;
};

const emptySkips = (): Record<LedgerSkipReason, number> => ({
  method_not_recorded: 0,
  method_not_supported: 0,
  payment_not_settled: 0,
  transaction_missing: 0,
  url_not_https: 0,
  attempted_at_missing: 0,
});

/** 記録を (canonical URL, method) ごとにまとめる（DB 無し）。 */
export function groupLedgerRecords(input: LedgerPlanInput): LedgerPlanned {
  const reader = new LedgerDatasetReader(input.dataDir);
  const only = input.onlyUrl ? canonicalUrl(input.onlyUrl)?.url ?? input.onlyUrl : null;
  const groups = new Map<string, LedgerUrlGroup>();
  const skipped = emptySkips();
  const ev: Record<RequestUrlEvidence, number> = {
    dataset_request_url_bare: 0,
    dataset_request_url_has_query: 0,
    dataset_row_unavailable: 0,
  };
  let filteredOutByUrl = 0;
  for (const { obs } of input.records) {
    if (only) {
      const c = canonicalUrl(obs.resourceUrl)?.url ?? obs.resourceUrl;
      if (c !== only) {
        filteredOutByUrl++;
        continue;
      }
    }
    const evidence = requestUrlEvidenceOf(obs, reader.rowOf(obs.source));
    const mapped = mapLedgerPurchase(obs, evidence);
    if (!mapped.ok) {
      skipped[mapped.reason]++;
      continue;
    }
    ev[evidence]++;
    const r = mapped.row;
    const key = `${r.method} ${r.canonicalUrl}`;
    const g = groups.get(key) ?? { key, method: r.method, canonicalUrl: r.canonicalUrl, resourceUrl: r.resourceUrl, rows: [] };
    g.rows.push(r);
    groups.set(key, g);
  }
  for (const g of groups.values()) g.rows.sort((a, b) => a.attemptedAt.getTime() - b.attemptedAt.getTime());
  return { groups: [...groups.values()].sort((a, b) => a.key.localeCompare(b.key)), skipped, requestUrlEvidence: ev, filteredOutByUrl };
}

function rowsFrom(raw: unknown): Record<string, unknown>[] {
  return (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as Record<string, unknown>[];
}

/**
 * 同じ canonical URL と method の出品が、この source 以外に 1 つでもあるか（あれば写さない）。
 * resource_id（表記の揺れの別名も）と、resource_id の無い古い行のための canonical_url ＋ method の両方で見る。
 */
export async function otherSourceListingExists(db: Db, g: Pick<LedgerUrlGroup, "method" | "canonicalUrl" | "resourceUrl">): Promise<boolean> {
  const ids = [resourceId(g.method, g.resourceUrl), ...resourceIdAliases(g.method, g.resourceUrl)];
  const raw = await db.execute(sql`
    SELECT 1 AS hit FROM x402_endpoints
    WHERE source <> ${DELIVERY_LEDGER_ENDPOINT_SOURCE}
      AND (resource_id IN (${sql.join(ids.map((id) => sql`${id}`), sql`, `)})
           OR (coalesce(canonical_url, resource_url) = ${g.canonicalUrl} AND coalesce(method, 'GET') = ${g.method}))
    LIMIT 1
  `);
  return rowsFrom(raw).length > 0;
}

/** 台帳の tx がもう x402_l1_purchases にあるか（どの source の行でも。冪等の鍵）。 */
async function existingTxs(db: Db, network: string, txs: readonly string[]): Promise<Set<string>> {
  if (txs.length === 0) return new Set();
  const out = new Set<string>();
  for (let i = 0; i < txs.length; i += 500) {
    const chunk = txs.slice(i, i + 500).map((t) => t.toLowerCase());
    const raw = await db.execute(sql`
      SELECT lower(tx_hash) AS tx FROM x402_l1_purchases
      -- blind-allow: idempotency read of the ledger ingest writer (tx only, nothing published)
      WHERE network = ${network} AND lower(tx_hash) IN (${sql.join(chunk.map((t) => sql`${t}`), sql`, `)})
    `);
    for (const r of rowsFrom(raw)) out.add(String(r.tx));
  }
  return out;
}

export type LedgerUrlOutcome = {
  method: string;
  url: string;
  target: boolean;
  records: number;
  toInsert: number;
  alreadyPresent: number;
  inserted: number;
  ledgerCodes: Record<string, number>;
  httpStatuses: Record<string, number>;
  firstAttemptAt: string | null;
  lastAttemptAt: string | null;
};

export type LedgerIngestResult = {
  apply: boolean;
  groups: number;
  targetUrls: number;
  inCatalogUrls: number;
  recordsInTargets: number;
  recordsInCatalogUrls: number;
  toInsert: number;
  alreadyPresent: number;
  inserted: number;
  perUrl: LedgerUrlOutcome[];
};

function countBy<T>(xs: readonly T[], f: (x: T) => string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const x of xs) out[f(x)] = (out[f(x)] ?? 0) + 1;
  return out;
}

/** 出品 1 行（同じ (resource_key, source) なら上書き）。条件は最新の記録の支払い。 */
async function upsertLedgerEndpoint(db: Db, g: LedgerUrlGroup): Promise<string> {
  const last = g.rows[g.rows.length - 1]!;
  const v = last.values;
  const accepts = [{ scheme: "exact", network: v.network, amount: v.amountUnits, asset: v.asset, payTo: v.payTo }];
  const ids = canonicalUrl(g.resourceUrl);
  const set = {
    resourceUrl: g.resourceUrl,
    method: g.method,
    network: v.network,
    payTo: v.payTo,
    priceAmount: v.amountUnits,
    priceAsset: v.asset,
    rawAccepts: accepts,
    status: "active",
    delistedAt: null,
    canonicalUrl: ids?.url ?? null,
    resourceId: last.resourceId,
    endpointHash: endpointHash(g.resourceUrl),
    payeeId: payeeId(v.network, v.payTo),
  };
  const ep = await db
    .insert(x402Endpoints)
    .values({ resourceKey: last.resourceKey, source: DELIVERY_LEDGER_ENDPOINT_SOURCE, ...set })
    .onConflictDoUpdate({
      target: [x402Endpoints.resourceKey, x402Endpoints.source],
      set: { ...set, lastSeenAt: sql`now()` },
    })
    .returning();
  const id = ep[0]?.id;
  if (!id) throw new Error("delivery-ledger-ingest: endpoint upsert returned no id");
  return id;
}

/**
 * 既定は書かない（apply=false）: 対象 URL・入れる件数・もうある件数を数えるだけ（DB は読むだけ）。
 * apply=true で、対象 URL の出品を upsert し、まだ無い tx の行を入れる。
 */
export async function ingestDeliveryLedger(
  db: Db,
  groups: readonly LedgerUrlGroup[],
  opts: { apply: boolean; catalogKeys?: CatalogKeys | null },
): Promise<LedgerIngestResult> {
  const res: LedgerIngestResult = {
    apply: opts.apply,
    groups: groups.length,
    targetUrls: 0,
    inCatalogUrls: 0,
    recordsInTargets: 0,
    recordsInCatalogUrls: 0,
    toInsert: 0,
    alreadyPresent: 0,
    inserted: 0,
    perUrl: [],
  };
  for (const g of groups) {
    const outcome: LedgerUrlOutcome = {
      method: g.method,
      url: g.canonicalUrl,
      target: false,
      records: g.rows.length,
      toInsert: 0,
      alreadyPresent: 0,
      inserted: 0,
      ledgerCodes: countBy(g.rows, (r) => String(r.values.rawResponseMeta.ledgerVerdictCode)),
      httpStatuses: countBy(g.rows, (r) => String(r.values.httpStatusPaid)),
      firstAttemptAt: g.rows[0]?.attemptedAt.toISOString() ?? null,
      lastAttemptAt: g.rows[g.rows.length - 1]?.attemptedAt.toISOString() ?? null,
    };
    res.perUrl.push(outcome);
    if (opts.catalogKeys ? catalogKeysContain(opts.catalogKeys, g) : await otherSourceListingExists(db, g)) {
      res.inCatalogUrls++;
      res.recordsInCatalogUrls += g.rows.length;
      continue;
    }
    outcome.target = true;
    res.targetUrls++;
    res.recordsInTargets += g.rows.length;

    const byNetwork = new Map<string, LedgerPurchaseRow[]>();
    for (const r of g.rows) byNetwork.set(r.network, [...(byNetwork.get(r.network) ?? []), r]);
    const fresh: LedgerPurchaseRow[] = [];
    for (const [network, rows] of byNetwork) {
      const have = await existingTxs(db, network, rows.map((r) => r.values.txHash));
      const seen = new Set<string>();
      for (const r of rows) {
        const k = r.values.txHash.toLowerCase();
        if (have.has(k) || seen.has(k)) {
          outcome.alreadyPresent++;
          continue;
        }
        seen.add(k);
        fresh.push(r);
      }
    }
    outcome.toInsert = fresh.length;
    res.toInsert += fresh.length;
    res.alreadyPresent += outcome.alreadyPresent;
    if (!opts.apply) continue;

    const endpointId = await upsertLedgerEndpoint(db, g);
    for (const r of fresh) {
      // 購入の表は列を名指さずに返させない（tests/l1-purchase-evidence.pg.test.ts の守り）。
      // fresh は既にある (network, tx) を除いた後なので、衝突は同時に別の書き手がいたときだけ（そのときも行は増えない）。
      const before = await existingTxs(db, String(r.values.network), [String(r.values.txHash)]);
      if (before.size === 0) {
        await db
          .insert(x402L1Purchases)
          .values({ endpointId, attemptedAt: r.attemptedAt, ...r.values })
          .onConflictDoNothing();
      }
      if (before.size === 0) {
        outcome.inserted++;
        res.inserted++;
      } else {
        outcome.alreadyPresent++;
        res.alreadyPresent++;
      }
    }
  }
  return res;
}

/** 既定の記録ディレクトリ（~/vet402-solana/data/records）と、その親（dataset の置場）。 */
export function ledgerDataDirOf(recordsDir: string): string {
  return dirname(recordsDir.replace(/\/+$/, ""));
}

// ------------------------------------------------------------
// psql だけで本番へ適用する道（2026-12-06 追加）。
// この環境では本番の DATABASE_URL を node / tsx に渡せない（2026-11-10 に試験が本番を書いた事故の後のフック）。
// 本番へは psql にシェル変数で渡すだけなので、
//   1. 目録の鍵を read-only の SELECT で取る（CATALOG_KEYS_SQL・psql -At -F$'\t'）
//   2. --catalog-keys で読み、--emit-sql で書き込む内容を 1 本の SQL にする（DB に繋がない）
//   3. 中身を確かめて psql で流す
// emit した SQL は --apply（ingestDeliveryLedger）と同じ行を作る（tests/delivery-ledger-ingest.pg.test.ts）。
// ------------------------------------------------------------

/**
 * 目録の鍵を取る read-only の SELECT（この source 以外の出品の canonical URL・method・resource_id）。
 * 使い方: psql "$PROD_DB" -At -F$'\t' -c "<この文>" > keys.tsv
 */
export const CATALOG_KEYS_SQL =
  `SELECT coalesce(canonical_url, resource_url) AS url, coalesce(method, 'GET') AS method, coalesce(resource_id, '') AS rid ` +
  `FROM x402_endpoints WHERE source <> '${DELIVERY_LEDGER_ENDPOINT_SOURCE}'`;

export type CatalogKeys = {
  /** `${method} ${canonical_url}` */
  urlMethods: Set<string>;
  resourceIds: Set<string>;
  lines: number;
  /** 形の違う行（3 列でない）。 */
  badLines: number;
};

/** CATALOG_KEYS_SQL の psql -At -F$'\t' 出力を読む。 */
export function parseCatalogKeys(text: string): CatalogKeys {
  const keys: CatalogKeys = { urlMethods: new Set(), resourceIds: new Set(), lines: 0, badLines: 0 };
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    const cols = line.replace(/\r$/, "").split("\t");
    if (cols.length !== 3) {
      keys.badLines++;
      continue;
    }
    keys.lines++;
    const [url, method, rid] = cols as [string, string, string];
    keys.urlMethods.add(`${method.toUpperCase()} ${url}`);
    if (rid !== "") keys.resourceIds.add(rid);
  }
  return keys;
}

/** otherSourceListingExists と同じ条件を鍵の一覧で見る。 */
export function catalogKeysContain(keys: CatalogKeys, g: Pick<LedgerUrlGroup, "method" | "canonicalUrl" | "resourceUrl">): boolean {
  const ids = [resourceId(g.method, g.resourceUrl), ...resourceIdAliases(g.method, g.resourceUrl)];
  if (ids.some((id) => keys.resourceIds.has(id))) return true;
  return keys.urlMethods.has(`${g.method} ${g.canonicalUrl}`);
}

/** SQL の文字列リテラル（standard_conforming_strings = on 前提: ' を重ねるだけ）。NUL は Postgres の text に入らないので拒む。 */
export function sqlText(v: string | null | undefined): string {
  if (v === null || v === undefined) return "NULL";
  if (v.includes("\u0000")) throw new Error("delivery-ledger-ingest: NUL in a SQL literal");
  return `'${v.replace(/'/g, "''")}'`;
}

function sqlInt(v: number | null): string {
  if (v === null) return "NULL";
  if (!Number.isSafeInteger(v)) throw new Error(`delivery-ledger-ingest: not an integer ${v}`);
  return `${v}::int`;
}

function sqlBool(v: boolean | null): string {
  return v === null ? "NULL::boolean" : v ? "TRUE" : "FALSE";
}

function sqlTs(v: Date | null): string {
  return v === null ? "NULL::timestamptz" : `${sqlText(v.toISOString())}::timestamptz`;
}

function sqlJson(v: unknown): string {
  return v === null || v === undefined ? "NULL::jsonb" : `${sqlText(JSON.stringify(v))}::jsonb`;
}

/** upsertLedgerEndpoint と同じ値（条件は最新の記録の支払い）。 */
function endpointValuesOf(g: LedgerUrlGroup) {
  const last = g.rows[g.rows.length - 1]!;
  const v = last.values;
  return {
    resourceKey: last.resourceKey,
    resourceUrl: g.resourceUrl,
    method: g.method,
    network: v.network,
    payTo: v.payTo,
    priceAmount: v.amountUnits,
    priceAsset: v.asset,
    rawAccepts: [{ scheme: "exact", network: v.network, amount: v.amountUnits, asset: v.asset, payTo: v.payTo }],
    canonicalUrl: canonicalUrl(g.resourceUrl)?.url ?? null,
    resourceId: last.resourceId,
    endpointHash: endpointHash(g.resourceUrl),
    payeeId: payeeId(v.network, v.payTo),
  };
}

export type EmitSqlResult = {
  sql: string;
  groups: number;
  targetUrls: number;
  inCatalogUrls: number;
  /** 書き出した購入の INSERT の数（もうある tx は流したときに NOT EXISTS で飛ぶ）。 */
  purchaseInserts: number;
  perUrl: { method: string; url: string; target: boolean; records: number }[];
};

/**
 * 書き込む内容を 1 本の SQL にする（DB に繋がない）。BEGIN; … COMMIT;。
 * 出品: INSERT … ON CONFLICT (resource_key, source) DO UPDATE（RETURNING は使わない）。
 * 購入: 出品の id は (resource_key, source) で引き直し、(network, lower(tx_hash)) が既にある行は WHERE NOT EXISTS で飛ばす。
 * 何度流しても同じ。
 */
export function emitDeliveryLedgerSql(groups: readonly LedgerUrlGroup[], keys: CatalogKeys, meta: { generatedAt?: Date; note?: string } = {}): EmitSqlResult {
  const out: string[] = [];
  const res: EmitSqlResult = { sql: "", groups: groups.length, targetUrls: 0, inCatalogUrls: 0, purchaseInserts: 0, perUrl: [] };
  out.push(`-- vet402 delivery ledger ingest (scripts/ingest-delivery-ledger.ts --emit-sql)`);
  out.push(`-- generated ${(meta.generatedAt ?? new Date()).toISOString()}${meta.note ? ` ${meta.note.replace(/\n/g, " ")}` : ""}`);
  out.push(`-- source = ${DELIVERY_LEDGER_ENDPOINT_SOURCE}; idempotent (endpoint upsert by resource_key+source, purchases skip existing (network, lower(tx_hash)))`);
  out.push("BEGIN;");
  const src = sqlText(DELIVERY_LEDGER_ENDPOINT_SOURCE);
  for (const g of groups) {
    const target = !catalogKeysContain(keys, g);
    res.perUrl.push({ method: g.method, url: g.canonicalUrl, target, records: g.rows.length });
    if (!target) {
      res.inCatalogUrls++;
      continue;
    }
    res.targetUrls++;
    const e = endpointValuesOf(g);
    const rk = sqlText(e.resourceKey);
    out.push("");
    out.push(`-- ${g.method} ${g.canonicalUrl} (${g.rows.length} records)`);
    out.push(
      `INSERT INTO x402_endpoints (resource_key, resource_url, source, method, network, pay_to, price_amount, price_asset, raw_accepts, status, delisted_at, canonical_url, resource_id, endpoint_hash, payee_id)\n` +
        `VALUES (${rk}, ${sqlText(e.resourceUrl)}, ${src}, ${sqlText(e.method)}, ${sqlText(e.network)}, ${sqlText(e.payTo)}, ${sqlText(e.priceAmount)}, ${sqlText(e.priceAsset)}, ${sqlJson(e.rawAccepts)}, 'active', NULL, ${sqlText(e.canonicalUrl)}, ${sqlText(e.resourceId)}, ${sqlText(e.endpointHash)}, ${sqlText(e.payeeId)})\n` +
        `ON CONFLICT (resource_key, source) DO UPDATE SET resource_url = EXCLUDED.resource_url, method = EXCLUDED.method, network = EXCLUDED.network, pay_to = EXCLUDED.pay_to, ` +
        `price_amount = EXCLUDED.price_amount, price_asset = EXCLUDED.price_asset, raw_accepts = EXCLUDED.raw_accepts, status = EXCLUDED.status, delisted_at = NULL, last_seen_at = now(), ` +
        `canonical_url = EXCLUDED.canonical_url, resource_id = EXCLUDED.resource_id, endpoint_hash = EXCLUDED.endpoint_hash, payee_id = EXCLUDED.payee_id;`,
    );
    for (const r of g.rows) {
      const v = r.values;
      out.push(
        `INSERT INTO x402_l1_purchases (endpoint_id, attempted_at, status, network, asset, pay_to, amount_units, spent_units, payer, tx_hash, auth_nonce, http_status_paid, latency_ms, payload_non_empty, content_type_match, l2_schema, raw_response_meta, settlement_verified, settlement_verified_at, settlement_verify_reason)\n` +
          `SELECT e.id, ${sqlTs(r.attemptedAt)}, ${sqlText(v.status)}, ${sqlText(v.network)}, ${sqlText(v.asset)}, ${sqlText(v.payTo)}, ${sqlText(v.amountUnits)}, ${sqlText(v.spentUnits)}, ${sqlText(v.payer)}, ${sqlText(v.txHash)}, NULL, ` +
          `${sqlInt(v.httpStatusPaid)}, NULL::int, ${sqlBool(v.payloadNonEmpty)}, NULL::boolean, ${sqlText(v.l2Schema)}, ${sqlJson(v.rawResponseMeta)}, ${sqlBool(v.settlementVerified)}, ${sqlTs(v.settlementVerifiedAt)}, ${sqlText(v.settlementVerifyReason)}\n` +
          `FROM x402_endpoints e WHERE e.resource_key = ${rk} AND e.source = ${src}\n` +
          `  AND NOT EXISTS (SELECT 1 FROM x402_l1_purchases p WHERE p.network = ${sqlText(v.network)} AND lower(p.tx_hash) = lower(${sqlText(v.txHash)}));`,
      );
      // blind-allow: emitted writer SQL; the NOT EXISTS reads only the tx key for idempotency, nothing is published
      res.purchaseInserts++;
    }
  }
  out.push("");
  out.push("COMMIT;");
  res.sql = `${out.join("\n")}\n`;
  return res;
}
