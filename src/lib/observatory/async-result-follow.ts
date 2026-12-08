// ============================================================
// 202 Accepted の結果を、支払いなしの GET で取りに行く（2026-12-08）。
//
// 形: 売り手の一部は、支払いの後に 202（受付）と、本文に結果の URL（poll_url など）を返し、結果は後でその URL から
// 取る。vet402 は今まで取りに行かなかったので、その行は「お金は動いたが結果を見届けていない」
// （判定の l1_paid_result_unseen・公開の settledResultUnseen）のまま残っていた。
//
// ここでやること（これだけ）:
//   - 台帳の 202 の行のうち、本文に結果の URL がある行（delivery.ts asyncResultUrlOf・https・掲載と同じホスト・
//     認証情報なし）だけを選び、その URL へ支払いなしの GET を 1 回打つ。
//   - 購入と同じ safeFetch を通す（内部・リンクローカル・ループバックの IP と、解決先が内部の名前を拒否・確かめた IP にだけ繋ぐ）。
//   - ポートは 443 だけ。リダイレクトは同じホストの https だけを追う（3 回まで）。他のホスト・http へは行かない。
//   - 送るヘッダーは accept と user-agent だけ。支払いヘッダー（X-PAYMENT・PAYMENT-SIGNATURE）・署名・認証・cookie は
//     付けない。このファイルは署名・支払いのモジュールを import しない（tests/l1-async-result-follow.test.ts が固定する）。
//   - 盲検の購入（blind_until がある行）は、購入と同じ一般的なブラウザの UA で取りに行く（vet402 を名乗らない）。
//     それ以外は購入と同じ vet402 の UA。名乗りを購入から変えない。
//   - 結果は raw_response_meta.asyncResult に書く。本文と URL は残さない（URL に売り手が渡したトークンが載ることがある）。
//   - 届いた（JSON の本文の status が完了の語）行だけを delivered: true にする。JSON でない本文は届いたにしない。待っても来ない・消えた・
//     読めない行は delivered: false のまま。売り手を責める側（l1_paid_not_delivered）には入れない（delivery.ts）。
//
// 規則の版: 2026-12-08.2（rules-version.ts ASYNC_RESULT_RULES_ROW）。発効より前は取りに行かず、発効より前の fetchedAt は
// 判定にも公開の数にも数えない（delivery.ts asyncMetaDeliveredSql）。スイッチが止まっていれば、判定と公開の数・文は
// 2026-12-08.1 のときと同じ（tests/l1-async-result-follow.test.ts）。
//
// 止めるスイッチ: runtime_flags.l1_async_result_follow。enabled = true の行があるときだけ走る。行が無い・表が無い・
// 読めない → 走らない（既定は止まっている）。お金を動かさない処理なので、読めないときは「走らない」側へ倒す。
//
// 売り手への負荷: 1 回の起動で最大 ASYNC_FOLLOW_MAX_ROWS_PER_RUN 行・同じホストは ASYNC_FOLLOW_MAX_PER_HOST_PER_RUN 行まで。
// 同じ行は ASYNC_FOLLOW_MIN_INTERVAL_HOURS 時間あけて、ASYNC_FOLLOW_MAX_ATTEMPTS 回で打ち切る（final）。
// 1 回の GET は ASYNC_FOLLOW_TIMEOUT_MS で切り、本文は ASYNC_FOLLOW_MAX_BYTES まで読む。
// ============================================================
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { isMissingSchemaError } from "@/lib/db/pg-errors";
import { ACCEPTED_NOT_DONE_HTTP, asyncResultUrlOf } from "@/lib/observatory/delivery";
import { ASYNC_RESULT_COUNTED_SINCE_MS } from "@/lib/decision/rules-version";
import { createSafeFetchImpl, UnsafeTargetError } from "@/lib/net/safe-fetch";
import { pinnedFetch, type PinnedFetchImpl } from "@/lib/net/pinned-fetch";
import type { AddressResolver } from "@/lib/net/public-address";

/** runtime_flags.name。enabled = true のときだけ取りに行く。 */
export const ASYNC_RESULT_FOLLOW_FLAG = "l1_async_result_follow";

/** raw_response_meta の鍵。 */
export const ASYNC_RESULT_META_KEY = "asyncResult";

/** 1 行あたりの GET の回数の上限。これを使い切ったら final（もう取りに行かない）。 */
export const ASYNC_FOLLOW_MAX_ATTEMPTS = 6;
/** 同じ行の GET の間隔（時間）。6 回 × 6 時間で、最初の GET から 30 時間あまり待つ。 */
export const ASYNC_FOLLOW_MIN_INTERVAL_HOURS = 6;
/** 1 回の起動で取りに行く行の上限。 */
export const ASYNC_FOLLOW_MAX_ROWS_PER_RUN = 12;
/** 1 回の起動で、同じホストへ取りに行く行の上限。 */
export const ASYNC_FOLLOW_MAX_PER_HOST_PER_RUN = 2;
/** 1 回の GET（リダイレクトを含む）の時間切れ。 */
export const ASYNC_FOLLOW_TIMEOUT_MS = 10_000;
/** 本文を読む上限（バイト）。超えた分は読まずに切る。 */
export const ASYNC_FOLLOW_MAX_BYTES = 256 * 1024;
/** 追うリダイレクトの回数の上限（同じホストの https だけ）。 */
export const ASYNC_FOLLOW_MAX_REDIRECTS = 3;
/** 取りに行く行の古さの上限（日）。売り手が結果を消している見込みが高い行に打ち続けない。 */
export const ASYNC_FOLLOW_MAX_ROW_AGE_DAYS = 120;
/** 支払いの直後すぎる行は待つ（分）。202 の直後に打っても processing が返るだけ。 */
export const ASYNC_FOLLOW_MIN_ROW_AGE_MINUTES = 10;

/** 購入と同じ UA（blind-purchase.ts と同じ文字列。支払いのモジュールを import しないためここに写し、試験で一致を固定する）。 */
export const ASYNC_FOLLOW_VET402_UA = "vet402-observatory-l1/1.0 (+https://vet402.com/observatory/methodology)";
export const ASYNC_FOLLOW_BLIND_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0";

/**
 * 1 回の GET の結果の分類。
 *   delivered  届いた（JSON の本文の status が完了の語のときだけ）
 *   pending    まだ処理中（202・本文の status が処理中の語・JSON でない本文に処理中の語）
 *   failed     売り手が失敗・取消・期限切れと答えた
 *   gone       404 / 410（結果が無い・消えた）
 *   error      それ以外の 4xx / 5xx
 *   unknown    2xx だが届いたと言える形でない（status の無い JSON・JSON でない本文・空）。final にしない
 *   refused    行き先が規則に合わない（他のホスト・443 以外・http・認証情報付き・内部の IP・解決先が内部・他のホストへの
 *              リダイレクト）。GET はしていない、
 *              またはリダイレクトの先には行っていない
 *   unreachable 時間切れ・接続できない
 */
export type AsyncOutcome = "delivered" | "pending" | "failed" | "gone" | "error" | "unknown" | "refused" | "unreachable";

export type AsyncResultMeta = {
  /** 最後に GET した時刻（ISO8601 UTC）。 */
  fetchedAt: string;
  /** 最初に GET した時刻。 */
  firstFetchedAt: string;
  /** 最後の GET の HTTP（リダイレクトを追った後）。答えが無ければ null。 */
  httpStatus: number | null;
  /** 最後の GET で読んだ本文のバイト数（上限で切った値）。 */
  bytes: number;
  /** 最後の GET の Content-Type（60 文字まで）。 */
  contentType: string | null;
  /** これまでの GET の回数。 */
  attempts: number;
  outcome: AsyncOutcome;
  /** 届いたか。true になった行は final。 */
  delivered: boolean;
  /** もう取りに行かない（届いた・消えた・失敗と答えた・回数を使い切った・行き先が規則に合わない）。 */
  final: boolean;
};

// ------------------------------------------------------------
// 行き先の規則
// ------------------------------------------------------------

/** 取りに行ってよい URL か: https・認証情報なし・ホストが掲載と同じ。 */
export function isAllowedAsyncTarget(url: string, resourceUrl: string): boolean {
  let u: URL;
  let base: URL;
  try {
    u = new URL(url);
    base = new URL(resourceUrl);
  } catch {
    return false;
  }
  if (u.protocol !== "https:") return false;
  if (u.username !== "" || u.password !== "") return false;
  // 443 だけ（https の既定ポート。URL は :443 を空に正規化する）。それ以外のポートの内部の口へ向けさせない。
  if (u.port !== "") return false;
  return u.hostname.toLowerCase() === base.hostname.toLowerCase();
}

/** 送るヘッダー（これ以外は付けない）。 */
export function asyncFollowHeaders(blind: boolean): Record<string, string> {
  return {
    accept: "application/json, */*;q=0.5",
    "user-agent": blind ? ASYNC_FOLLOW_BLIND_UA : ASYNC_FOLLOW_VET402_UA,
  };
}

// ------------------------------------------------------------
// 本文の分類
// ------------------------------------------------------------

const DONE_WORDS = new Set(["complete", "completed", "succeeded", "success", "successful", "done", "finished", "ready", "fulfilled", "delivered"]);
const PENDING_WORDS = new Set([
  "queued",
  "pending",
  "processing",
  "running",
  "in_progress",
  "in-progress",
  "inprogress",
  "started",
  "accepted",
  "submitted",
  "waiting",
  "created",
  "scheduled",
  "generating",
]);
const FAILED_WORDS = new Set(["failed", "failure", "error", "errored", "cancelled", "canceled", "expired", "rejected", "timeout", "timed_out"]);

function wordClass(w: unknown): "done" | "pending" | "failed" | null {
  if (typeof w !== "string") return null;
  const k = w.trim().toLowerCase();
  if (DONE_WORDS.has(k)) return "done";
  if (PENDING_WORDS.has(k)) return "pending";
  if (FAILED_WORDS.has(k)) return "failed";
  return null;
}

const STATUS_KEYS = ["status", "state", "job_status", "jobStatus"] as const;
const NEST_KEYS = ["job", "data", "result", "task", "order"] as const;

/** JSON の本文から status の語を拾う（最上位、なければ job / data / result / task / order の 1 段下）。 */
function statusWordOfJson(o: unknown): "done" | "pending" | "failed" | null {
  if (!o || typeof o !== "object" || Array.isArray(o)) return null;
  const r = o as Record<string, unknown>;
  for (const k of STATUS_KEYS) {
    const c = wordClass(r[k]);
    if (c) return c;
  }
  for (const n of NEST_KEYS) {
    const inner = r[n];
    if (inner && typeof inner === "object" && !Array.isArray(inner)) {
      for (const k of STATUS_KEYS) {
        const c = wordClass((inner as Record<string, unknown>)[k]);
        if (c) return c;
      }
    }
  }
  return null;
}

/** 本文が上限で切れて JSON として読めないとき（JSON の Content-Type で上限まで読んだときだけ）、最初の "status": "…" を拾う。 */
function statusWordOfTruncatedJson(text: string): "done" | "pending" | "failed" | null {
  const m = /^\s*\{[\s\S]*?"(?:status|state|job_status|jobStatus)"\s*:\s*"([A-Za-z_-]{2,24})"/.exec(text);
  return m ? wordClass(m[1]) : null;
}

/** JSON でない本文に、処理中の語が出てくるか（"processing"・"Job still running" など）。届いたの根拠には使わない。 */
function mentionsPending(text: string): boolean {
  const t = text.slice(0, 2000).toLowerCase();
  for (const w of PENDING_WORDS) if (new RegExp(`\\b${w.replace(/[-_]/g, "[-_ ]?")}\\b`).test(t)) return true;
  return false;
}

/**
 * 1 回の GET の答えを分類する（純関数）。
 * 届いた（delivered）は、本文が JSON で、status（state・job_status、または job / data / result / task / order の 1 段下）の
 * 語が完了の語のときだけ。公開の規則の文「the answer says the job is complete」と同じ。JSON でない本文は、中身が
 * 何であっても delivered にしない（処理中の語があれば pending、なければ unknown。どちらも final にしない）。
 */
export function classifyAsyncAnswer(a: { httpStatus: number | null; contentType: string | null; bytes: number; text: string; truncated?: boolean }): AsyncOutcome {
  const h = a.httpStatus;
  if (h === null) return "unreachable";
  if (h === ACCEPTED_NOT_DONE_HTTP) return "pending";
  if (h === 404 || h === 410) return "gone";
  if (h < 200 || h > 299) return "error";
  if (a.bytes <= 0) return "unknown";
  let parsed: unknown;
  let isJson = false;
  try {
    parsed = JSON.parse(a.text);
    isJson = true;
  } catch {
    isJson = false;
  }
  let word: "done" | "pending" | "failed" | null = null;
  if (isJson) word = statusWordOfJson(parsed);
  else if (a.truncated === true && (a.contentType ?? "").toLowerCase().includes("json")) word = statusWordOfTruncatedJson(a.text);
  if (word === "done") return "delivered";
  if (word === "pending") return "pending";
  if (word === "failed") return "failed";
  if (!isJson && mentionsPending(a.text)) return "pending";
  return "unknown";
}

/** 前回の記録と今回の結果から、次に書く asyncResult を作る（純関数）。 */
export function nextAsyncMeta(
  prev: Partial<AsyncResultMeta> | null | undefined,
  now: Date,
  r: { outcome: AsyncOutcome; httpStatus: number | null; bytes: number; contentType: string | null },
): AsyncResultMeta {
  const attempts = (typeof prev?.attempts === "number" && Number.isFinite(prev.attempts) ? prev.attempts : 0) + 1;
  const at = now.toISOString();
  const delivered = r.outcome === "delivered";
  const terminal = delivered || r.outcome === "gone" || r.outcome === "failed" || r.outcome === "refused";
  return {
    fetchedAt: at,
    firstFetchedAt: typeof prev?.firstFetchedAt === "string" ? prev.firstFetchedAt : at,
    httpStatus: r.httpStatus,
    bytes: r.bytes,
    contentType: r.contentType ? r.contentType.slice(0, 60) : null,
    attempts,
    outcome: r.outcome,
    delivered,
    final: terminal || attempts >= ASYNC_FOLLOW_MAX_ATTEMPTS,
  };
}

// ------------------------------------------------------------
// GET（支払いなし）
// ------------------------------------------------------------

/**
 * 1 ホップぶんの送り手（safe-fetch.ts の PinnedFetchImpl と同じ形）。pin は safeFetch が確かめた公開の IP。
 * 本番は pinnedFetch（確かめた IP にだけ繋ぐ・DNS を引き直さない）。試験は差し替える。
 */
export type FetchLike = PinnedFetchImpl;

async function readCapped(res: Response, maxBytes: number): Promise<{ bytes: number; text: string }> {
  if (!res.body) return { bytes: 0, text: "" };
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      const take = value.byteLength > maxBytes - total ? value.subarray(0, maxBytes - total) : value;
      chunks.push(take);
      total += take.byteLength;
    }
  } finally {
    try {
      await reader.cancel();
    } catch {
      /* 読み終わった本文の cancel は失敗してよい */
    }
  }
  const buf = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    buf.set(c, off);
    off += c.byteLength;
  }
  return { bytes: total, text: new TextDecoder("utf-8", { fatal: false }).decode(buf) };
}

export type AsyncFetchResult = { outcome: AsyncOutcome; httpStatus: number | null; bytes: number; contentType: string | null };

/** 行き先が規則に合わない（他のホスト・443 以外のポート・http・認証情報付き）ので、その先へは繋がない。 */
class AsyncTargetRefused extends Error {}

/**
 * 結果の URL へ支払いなしの GET を打つ。購入の側と同じ safeFetch（l1-runner.ts の createSafeFetchImpl と同じ関門）を通す:
 *   - 内部・リンクローカル・ループバックの IP、DNS の解決先が内部の名前（rebinding）は繋ぐ前に拒否（UnsafeTargetError）
 *   - 確かめた IP にだけ繋ぐ（pinnedFetch・DNS を引き直さない）
 *   - https だけ（httpsOnly）。リダイレクトは 3 回まで、各ホップで同じ関門
 * 加えて、各ホップの前に isAllowedAsyncTarget（掲載と同じホスト・443・認証情報なし）を確かめ、合わなければ繋がない。
 */
export async function fetchAsyncResult(
  url: string,
  opts: { resourceUrl: string; blind: boolean; fetchImpl?: FetchLike; resolve?: AddressResolver; timeoutMs?: number; maxBytes?: number },
): Promise<AsyncFetchResult> {
  if (!isAllowedAsyncTarget(url, opts.resourceUrl)) return { outcome: "refused", httpStatus: null, bytes: 0, contentType: null };
  const transport: FetchLike = opts.fetchImpl ?? pinnedFetch;
  const hopGate: PinnedFetchImpl = (hopUrl, init, pin) => {
    if (!isAllowedAsyncTarget(hopUrl, opts.resourceUrl)) throw new AsyncTargetRefused(hopUrl);
    return transport(hopUrl, init, pin);
  };
  const guarded = createSafeFetchImpl({
    fetchImpl: hopGate,
    httpsOnly: true,
    maxRedirects: ASYNC_FOLLOW_MAX_REDIRECTS,
    ...(opts.resolve ? { resolve: opts.resolve } : {}),
  });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? ASYNC_FOLLOW_TIMEOUT_MS);
  try {
    const res = await guarded(url, { method: "GET", headers: asyncFollowHeaders(opts.blind), signal: controller.signal });
    if (res.status >= 300 && res.status <= 399) {
      try {
        await res.body?.cancel();
      } catch {
        /* 無視 */
      }
      return { outcome: "error", httpStatus: res.status, bytes: 0, contentType: null };
    }
    const contentType = res.headers.get("content-type");
    const maxBytes = opts.maxBytes ?? ASYNC_FOLLOW_MAX_BYTES;
    const body = await readCapped(res, maxBytes);
    const outcome = classifyAsyncAnswer({ httpStatus: res.status, contentType, bytes: body.bytes, text: body.text, truncated: body.bytes >= maxBytes });
    return { outcome, httpStatus: res.status, bytes: body.bytes, contentType };
  } catch (error) {
    if (error instanceof AsyncTargetRefused) return { outcome: "refused", httpStatus: null, bytes: 0, contentType: null };
    if (error instanceof UnsafeTargetError) {
      // 名前が引けないのは一時的なことがある（final にしない）。回数切れのリダイレクトは error。内部の IP・http は refused。
      if (error.reason === "unresolvable") return { outcome: "unreachable", httpStatus: null, bytes: 0, contentType: null };
      if (error.reason === "too_many_redirects") return { outcome: "error", httpStatus: null, bytes: 0, contentType: null };
      return { outcome: "refused", httpStatus: null, bytes: 0, contentType: null };
    }
    return { outcome: "unreachable", httpStatus: null, bytes: 0, contentType: null };
  } finally {
    clearTimeout(timer);
  }
}

// ------------------------------------------------------------
// 止めるスイッチ
// ------------------------------------------------------------

type Db = NonNullable<ReturnType<typeof getDb>>;
type Executor = Pick<Db, "execute">;

function rowsOf<T>(raw: unknown): T[] {
  return (Array.isArray(raw) ? raw : (raw as { rows?: unknown[] }).rows ?? []) as T[];
}

/** スイッチを読む。enabled = true の行があるときだけ true。行が無い・表が無い・読めない → false（止まったまま）。 */
export async function asyncFollowEnabled(db: Executor | null): Promise<{ enabled: boolean; reason: string }> {
  if (!db) return { enabled: false, reason: "no_db" };
  try {
    const row = rowsOf<{ enabled: unknown }>(await db.execute(sql`SELECT enabled FROM runtime_flags WHERE name = ${ASYNC_RESULT_FOLLOW_FLAG}`))[0];
    if (!row) return { enabled: false, reason: "no_flag_row" };
    const on = row.enabled === true || row.enabled === "t" || row.enabled === "true";
    return { enabled: on, reason: on ? "flag_on" : "flag_off" };
  } catch (error) {
    if (isMissingSchemaError(error)) return { enabled: false, reason: "flag_table_absent" };
    return { enabled: false, reason: "flag_unreadable" };
  }
}

// ------------------------------------------------------------
// 1 回の起動
// ------------------------------------------------------------

export type AsyncCandidate = {
  id: string;
  resourceUrl: string;
  bodyHead: string | null;
  blind: boolean;
  automatedAccessProhibited: boolean;
  prev: Partial<AsyncResultMeta> | null;
};

/** 候補を選ぶ（純関数）: URL がある行だけ・自動アクセス禁止の掲載を外す・ホストごとと全体の上限。 */
export function pickAsyncTargets(
  rows: readonly AsyncCandidate[],
  limits: { maxRows?: number; maxPerHost?: number } = {},
): { row: AsyncCandidate; url: string }[] {
  const maxRows = limits.maxRows ?? ASYNC_FOLLOW_MAX_ROWS_PER_RUN;
  const maxPerHost = limits.maxPerHost ?? ASYNC_FOLLOW_MAX_PER_HOST_PER_RUN;
  const perHost = new Map<string, number>();
  const out: { row: AsyncCandidate; url: string }[] = [];
  for (const row of rows) {
    if (out.length >= maxRows) break;
    if (row.automatedAccessProhibited) continue;
    if (row.prev?.final === true) continue;
    const url = asyncResultUrlOf(row.bodyHead, row.resourceUrl);
    if (!url || !isAllowedAsyncTarget(url, row.resourceUrl)) continue;
    const host = new URL(url).hostname.toLowerCase();
    const n = perHost.get(host) ?? 0;
    if (n >= maxPerHost) continue;
    perHost.set(host, n + 1);
    out.push({ row, url });
  }
  return out;
}

function asPrev(v: unknown): Partial<AsyncResultMeta> | null {
  const x = typeof v === "string" ? (() => { try { return JSON.parse(v) as unknown; } catch { return null; } })() : v;
  return x && typeof x === "object" && !Array.isArray(x) ? (x as Partial<AsyncResultMeta>) : null;
}

/** 候補の行を読む。202・settled・窓の中・final でない・前の GET から間隔があいた行。 */
async function loadCandidates(db: Executor, now: Date): Promise<AsyncCandidate[]> {
  const raw = await db.execute(sql`
    SELECT p.id::text AS id, e.resource_url, p.raw_response_meta->>'bodyHead' AS body_head,
           (p.blind_until IS NOT NULL) AS blind,
           coalesce(e.automated_access_prohibited, false) AS automated_access_prohibited,
           p.raw_response_meta->${ASYNC_RESULT_META_KEY} AS prev
    FROM x402_l1_purchases p
    JOIN x402_endpoints e ON e.id = p.endpoint_id
    -- blind-allow: 内部の cron だけが読む。盲検の行は購入と同じブラウザの UA で取りに行き、公開の面には何も出さない。
    WHERE p.status = 'settled' AND p.http_status_paid = ${ACCEPTED_NOT_DONE_HTTP}
      AND jsonb_typeof(p.raw_response_meta) = 'object'
      AND p.attempted_at >= ${now.toISOString()}::timestamptz - make_interval(days => ${ASYNC_FOLLOW_MAX_ROW_AGE_DAYS})
      AND p.attempted_at <= ${now.toISOString()}::timestamptz - make_interval(mins => ${ASYNC_FOLLOW_MIN_ROW_AGE_MINUTES})
      AND coalesce(p.raw_response_meta->${ASYNC_RESULT_META_KEY}->>'final', 'false') <> 'true'
      AND (p.raw_response_meta->${ASYNC_RESULT_META_KEY}->>'fetchedAt' IS NULL
           OR (p.raw_response_meta->${ASYNC_RESULT_META_KEY}->>'fetchedAt')::timestamptz
              <= ${now.toISOString()}::timestamptz - make_interval(hours => ${ASYNC_FOLLOW_MIN_INTERVAL_HOURS}))
    ORDER BY p.attempted_at DESC
    LIMIT 200
  `);
  return rowsOf<Record<string, unknown>>(raw).map((r) => ({
    id: String(r.id),
    resourceUrl: String(r.resource_url),
    bodyHead: typeof r.body_head === "string" ? r.body_head : null,
    blind: r.blind === true || r.blind === "t",
    automatedAccessProhibited: r.automated_access_prohibited === true || r.automated_access_prohibited === "t",
    prev: asPrev(r.prev),
  }));
}

/** raw_response_meta.asyncResult だけを書く。202・settled の行にだけ当たる（他の列は触らない）。 */
async function writeAsyncMeta(db: Executor, id: string, meta: AsyncResultMeta): Promise<void> {
  await db.execute(sql`
    UPDATE x402_l1_purchases
    SET raw_response_meta = raw_response_meta || jsonb_build_object(${ASYNC_RESULT_META_KEY}::text, ${JSON.stringify(meta)}::jsonb)
    WHERE id = ${id}::uuid AND status = 'settled' AND http_status_paid = ${ACCEPTED_NOT_DONE_HTTP}
      AND jsonb_typeof(raw_response_meta) = 'object'
  `);
}

export type AsyncFollowSummary = {
  enabled: boolean;
  reason: string;
  candidates: number;
  fetched: number;
  outcomes: Partial<Record<AsyncOutcome, number>>;
};

/** cron の本体。スイッチが止まっていれば DB の候補も読まず、1 件も GET しない。 */
export async function runAsyncResultFollow(
  deps: { db?: Executor | null; fetchImpl?: FetchLike; resolve?: AddressResolver; now?: () => Date; loadRows?: (db: Executor, now: Date) => Promise<AsyncCandidate[]> } = {},
): Promise<AsyncFollowSummary> {
  const db = deps.db === undefined ? getDb() : deps.db;
  const flag = await asyncFollowEnabled(db);
  if (!flag.enabled || !db) return { enabled: false, reason: flag.reason, candidates: 0, fetched: 0, outcomes: {} };
  const now = (deps.now ?? (() => new Date()))();
  // 規則 2026-12-08.2 の発効より前は取りに行かない（発効より前の fetchedAt は判定に数えないので、打つだけ売り手の負荷になる）。
  if (now.getTime() < ASYNC_RESULT_COUNTED_SINCE_MS) return { enabled: false, reason: "before_rules_effective", candidates: 0, fetched: 0, outcomes: {} };
  const rows = await (deps.loadRows ?? loadCandidates)(db, now);
  const targets = pickAsyncTargets(rows);
  const outcomes: Partial<Record<AsyncOutcome, number>> = {};
  for (const t of targets) {
    const r = await fetchAsyncResult(t.url, { resourceUrl: t.row.resourceUrl, blind: t.row.blind, fetchImpl: deps.fetchImpl, resolve: deps.resolve });
    outcomes[r.outcome] = (outcomes[r.outcome] ?? 0) + 1;
    await writeAsyncMeta(db, t.row.id, nextAsyncMeta(t.row.prev, (deps.now ?? (() => new Date()))(), r));
  }
  return { enabled: true, reason: flag.reason, candidates: rows.length, fetched: targets.length, outcomes };
}
