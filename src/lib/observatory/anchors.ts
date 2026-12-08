// ============================================================
// 台帳ハッシュチェーン（TEE設計 docs/tee-zk-integrity.md Stage 0）。
//
// 何を固定するか: その UTC 日の全 L1 行（全 status・主キー昇順）を安定した
// 射影で正規化JSONにし、前日の root を先頭に連結して sha256 を取る。
// 過去のどの行を書き換えても、その日以降の全 root が検算で崩れる——
// 「この記録がこの時点で存在した」を第三者が末尾から検証できる。
//
// 誰でも再計算できることが価値なので、射影・順序・連結規則はこのファイルが
// 正典（変更は root の断絶を意味する。変更するなら新チェーンとして明示）。
//
// オンチェーンへの刻印（anchored_tx）は ANCHOR_WRITES_ENABLED（既定OFF・
// ガス代）。刻印済みの日の root は**いかなる理由でも上書きしない**——
// 食い違いは conflict_frozen として返し、呼び手（cron）が ALERT に出す。
//
// 2026-11-10 公平審査（3.8 の 6c）: 日次ジョブが止まった日は、後から埋めない。
// 後で計算した root を「その日のヘッド」として出すと、その日に封印していない
// ものを封印済みに見せる（probe402 の 11/5〜7 の穴と同じ形）。止まった日は
// ledger_anchors に行を作らず、次に封印する日はその前に存在する最新の root に
// 繋ぐ。穴は chainContinuity の gaps と、anchors の GET の missingHeadDays に
// 「その日はヘッドが無い」として出る。後ろに日が繋がった root は書き換えない。
// ============================================================
import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { INTEGRITY_1_3_RELEASE, anchorDayUsesBlindCommit, type Integrity13Release } from "@/lib/decision/rules-version";
import { blindCommitment, blindIncompleteMarker } from "@/lib/observatory/blind";
import { jcsSerialize } from "@/lib/signing/jcs";
import { getDb } from "@/lib/db/client";
import { utcDayStartOf } from "@/lib/db/utc-day";
import { anchorPayloadForDay as monthlyAnchorPayloadForDay } from "@/lib/observatory/monthly-freeze";
import { appendMerkleRootLine } from "@/lib/receipts/inclusion-proof";
import { appendPurchaseReceiptLines } from "@/lib/receipts/purchase-receipt";
import { purchaseReceiptShasIssuedOnDay } from "@/lib/receipts/purchase-receipt-store";
import { logServerErrorSafe } from "@/lib/util/log-safe";

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isAnchorWritesEnabled(): boolean {
  return process.env.ANCHOR_WRITES_ENABLED === "true";
}

type Db = NonNullable<ReturnType<typeof getDb>>;

/**
 * その UTC 日の刻印で、行を公開の rows に載せない条件。
 * blind_until がその日の始まりより後なら、日をまたいだあとも同じ分類になる（now() では分けない）。
 * 引退して blind_until が過去になっても、その日の本文は変わらない。
 */
export function blindCoversAnchorDay(
  row: { blind_until?: Date | string | null },
  day: string,
): boolean {
  const until = row.blind_until;
  if (until === null || until === undefined || until === "") return false;
  const untilMs = until instanceof Date ? until.getTime() : new Date(until).getTime();
  if (!Number.isFinite(untilMs)) return false;
  return untilMs > Date.parse(`${day}T00:00:00.000Z`);
}

function anchorRowWithoutBlindColumns(row: Record<string, unknown>): Record<string, unknown> {
  const { blind_until: _b, blind_salt: _s, ...rest } = row;
  return rest;
}

/**
 * 盲検行を集約 commitment に畳むときの1行。公開本文には出さない。
 * payer と tx は、salt が揃えば blindCommitment、欠ければ purchase id の marker。
 * id・pay_to・額・時刻はこの射影の中だけで、公開 JSON の rows には残さない。
 */
export function projectBlindAnchorRow(row: Record<string, unknown>): Record<string, unknown> {
  const payer = typeof row.payer === "string" ? row.payer : "";
  const tx = typeof row.tx_hash === "string" ? row.tx_hash : "";
  const salt = typeof row.blind_salt === "string" ? row.blind_salt : "";
  const rest = anchorRowWithoutBlindColumns(row);
  if (payer && tx && salt) {
    const commit = blindCommitment(payer, tx, salt);
    return { ...rest, payer: commit, tx_hash: commit };
  }
  const id = typeof row.id === "string" ? row.id : "";
  const marker = blindIncompleteMarker(id);
  return { ...rest, payer: marker, tx_hash: marker };
}

/** その日の盲検行を、行を増やさない1つの commitment に畳む。順序は id 昇順のまま。 */
export function aggregateBlindAnchorCommitment(projected: readonly Record<string, unknown>[]): string {
  return createHash("sha256").update(jcsSerialize([...projected]), "utf8").digest("hex");
}

// 日の境界は UTC で明示する（2026-09-29 監査 6 周目）。`${day}::date` は timestamptz と比べる瞬間に
// 接続の TimeZone で解釈される——本番（GMT）では UTC 日と同じだが、接続設定が変わると root が別の行の集合を
// 指す。utcDayStartOf は TimeZone に依らず同じ瞬間（tests/audit-r6-consistency.pg.test.ts）。
/** その日の正規化ペイロード（決定的・主キー昇順）。export はテスト用（TimeZone を変えた接続で同じ行を返すか）。 */
export async function canonicalDayPayload(
  db: Pick<Db, "execute">,
  day: string,
  integrity13Release: Integrity13Release | null = INTEGRITY_1_3_RELEASE,
): Promise<{ payload: string; count: number }> {
  const baseSelect = sql`
    SELECT pu.id::text AS id, pu.endpoint_id::text AS endpoint_id,
           to_char(pu.attempted_at AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS attempted_at,
           pu.status, pu.network, pu.asset, pu.pay_to, pu.amount_units, pu.spent_units,
           pu.payer, pu.tx_hash, pu.http_status_paid, pu.latency_ms, pu.l2_schema
  `;
  const blindExtras = anchorDayUsesBlindCommit(day, integrity13Release)
    ? sql`, pu.blind_until, pu.blind_salt`
    : sql``;
  const raw = await db.execute(sql`
    ${baseSelect}${blindExtras}
    FROM x402_l1_purchases pu WHERE pu.attempted_at >= ${utcDayStartOf(day)} AND pu.attempted_at < ${utcDayStartOf(day)} + interval '1 day'
    -- blind-allow: reads blind rows only to fold them into one aggregate commitment; the public day body omits those rows
    ORDER BY pu.id ASC
  `);
  const rawRows = (Array.isArray(raw) ? raw : (raw as { rows?: unknown[] }).rows ?? []) as Record<
    string,
    unknown
  >[];
  // 12/14 以前は SELECT の行をそのまま JSON にする（盲検列を足さない。origin/main とバイト一致）。
  if (!anchorDayUsesBlindCommit(day, integrity13Release)) {
    return { payload: JSON.stringify({ v: 1, day, rows: rawRows }), count: rawRows.length };
  }
  const rows: Record<string, unknown>[] = [];
  const blindProjected: Record<string, unknown>[] = [];
  for (const row of rawRows) {
    if (blindCoversAnchorDay(row as { blind_until?: Date | string | null }, day)) {
      blindProjected.push(projectBlindAnchorRow(row));
    } else {
      rows.push(anchorRowWithoutBlindColumns(row));
    }
  }
  const body: { v: 1; day: string; rows: Record<string, unknown>[]; blind_commitment?: string } = {
    v: 1,
    day,
    rows,
  };
  // 盲検行が無い日は欄を足さない。ある日は rows の件数を変えず、別欄に集約を1つ置く。
  if (blindProjected.length > 0) body.blind_commitment = aggregateBlindAnchorCommitment(blindProjected);
  return { payload: JSON.stringify(body), count: rows.length };
}

/**
 * その日に封印するバイト列: L1 行の正規化 JSON → 月次凍結の行（monthly-freeze.ts）→ その日に出した購入受領証の行
 * （purchase-receipt:v1:<receipt_sha256>、2026-11-30 A-L4 R8）。受領証が無い日は、受領証を出す前と同じバイト列。
 * 受領証の issued_at は DB の時計の前後 10 分しか受け付けない（scripts/sql/2026-12-01-purchase-receipts.sql）ので、
 * 日 D を封印した後（D+1 の 10:30 UTC）に D の受領証が増えることはない。
 */
export async function anchorPayloadForDay(db: Pick<Db, "execute">, day: string, ledgerPayload: string): Promise<string> {
  const withMonthly = await monthlyAnchorPayloadForDay(db, day, ledgerPayload);
  const receiptShas = await purchaseReceiptShasIssuedOnDay(db, day);
  // 2026-12-08 包含証明（inclusion-proof.ts）: MERKLE_ROOT_LINE_FROM_DAY 以降の受領証がある日だけ、末尾に merkle-root:v1:<root> を1行。
  return appendMerkleRootLine(appendPurchaseReceiptLines(withMonthly, receiptShas), day, receiptShas);
}

export type AnchorResult = {
  day: string;
  rootHash: string;
  /** conflict_frozen のとき、今の行から計算し直した root（保存値は rootHash のまま）。 */
  recomputedRoot?: string;
  entryCount: number;
  /** created | unchanged | updated | conflict_frozen */
  status: "created" | "unchanged" | "updated" | "conflict_frozen";
};

const DAY_MS = 86_400_000;

/** from..to（閉区間）のうち have に無い日。 */
export function missingDaysBetween(from: string, to: string, have: readonly string[]): string[] {
  const set = new Set(have);
  const out: string[] = [];
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += DAY_MS) {
    const d = new Date(t).toISOString().slice(0, 10);
    if (!set.has(d)) out.push(d);
  }
  return out;
}

/**
 * 鎖の検証は「連結」と「連続」の両方。連結だけ見ると、欠けた日を飛ばして
 * 繋いだ鎖が intact に見える（2026-09-02 監査で実際にそうなっていた）。
 */
export function chainContinuity(
  newestFirst: readonly { day: string; rootHash: string; prevRoot: string | null }[],
): { linked: boolean; contiguous: boolean; gaps: string[]; intact: boolean } {
  let linked = true;
  const gaps: string[] = [];
  for (let i = 0; i + 1 < newestFirst.length; i++) {
    const newer = newestFirst[i];
    const older = newestFirst[i + 1];
    if (newer.prevRoot !== older.rootHash) linked = false;
    gaps.push(...missingDaysBetween(older.day, newer.day, [older.day, newer.day]));
  }
  return { linked, contiguous: gaps.length === 0, gaps, intact: linked && gaps.length === 0 };
}

/**
 * day より前に存在する最新の root（無ければ genesis = null）。穴を跨いでも繋ぐ。
 * 穴は埋めず、chainContinuity が gaps として名指しする（2026-11-10）。
 */
async function latestRootBefore(db: Db, day: string): Promise<string | null> {
  const raw = await db.execute(sql`
    SELECT root_hash FROM ledger_anchors WHERE day < ${day} ORDER BY day DESC LIMIT 1
  `);
  const rows = (Array.isArray(raw) ? raw : (raw as { rows?: unknown[] }).rows ?? []) as { root_hash: string }[];
  return rows.length > 0 ? rows[0].root_hash : null;
}

/** day より後に封印済みの日があるか。あれば day の root は後ろの鎖に入っている。 */
async function hasLaterAnchor(db: Db, day: string): Promise<boolean> {
  const raw = await db.execute(sql`SELECT 1 FROM ledger_anchors WHERE day > ${day} LIMIT 1`);
  return ((Array.isArray(raw) ? raw : (raw as { rows?: unknown[] }).rows ?? []) as unknown[]).length > 0;
}

/**
 * `to` の日だけを封印する。欠けた日は埋めない（2026-11-10 公平審査 3.8 の 6c）。
 * 戻り値は 1 件（`to` の結果）。呼び手の配列の形は 2026-09-02 からのものを保つ。
 */
export async function anchorThrough(to: string): Promise<AnchorResult[]> {
  if (!DAY_RE.test(to)) throw new Error(`anchorThrough: not a YYYY-MM-DD day: ${to}`);
  const result = [await anchorDay(to)];
  const db = getDb();
  // 封印は済んでいる。古い日のバイト列を残す処理が落ちても、cron の後続（他の日次の仕事）を止めない。
  if (db) {
    try {
      await retainSealedPayloads(db);
    } catch (error) {
      logServerErrorSafe("anchorThrough.retainSealedPayloads", error);
    }
  }
  return result;
}

/**
 * 封印時のバイト列を持っていない日のうち、今の行がまだ封印した root に一致する日について、そのバイト列を残す
 * （2026-11-23）。一致するなら今のバイト列は封印時のものと同じなので、後で行が変わっても検算できるようになる。
 * 一致しない日は何もしない（当時のバイト列は作り直せない。null のまま公開し、その旨を書く）。
 */
export async function retainSealedPayloads(db: Pick<Db, "execute">, limit = 400): Promise<{ retained: string[]; drifted: string[] }> {
  const raw = await db.execute(sql`
    SELECT day, root_hash, prev_root FROM ledger_anchors WHERE sealed_payload IS NULL ORDER BY day DESC LIMIT ${limit}
  `);
  const rows = (Array.isArray(raw) ? raw : (raw as { rows?: unknown[] }).rows ?? []) as {
    day: string;
    root_hash: string;
    prev_root: string | null;
  }[];
  const retained: string[] = [];
  const drifted: string[] = [];
  for (const r of rows) {
    const day = String(r.day);
    const { payload: ledgerPayload } = await canonicalDayPayload(db, day);
    const payload = await anchorPayloadForDay(db, day, ledgerPayload);
    const recomputed = createHash("sha256")
      .update(r.prev_root ?? "genesis")
      .update("\n")
      .update(payload)
      .digest("hex");
    if (recomputed !== r.root_hash) {
      drifted.push(day);
      continue;
    }
    await db.execute(sql`
      UPDATE ledger_anchors SET sealed_payload = ${payload} WHERE day = ${day} AND root_hash = ${r.root_hash} AND sealed_payload IS NULL
    `);
    retained.push(day);
  }
  return { retained, drifted };
}

export async function anchorDay(day: string): Promise<AnchorResult> {
  if (!DAY_RE.test(day)) throw new Error(`anchorDay: not a YYYY-MM-DD day: ${day}`);
  const db = getDb();
  if (!db) throw new Error("anchorDay: DATABASE_URL is not configured");

  const { payload: ledgerPayload, count } = await canonicalDayPayload(db, day);
  const payload = await anchorPayloadForDay(db, day, ledgerPayload);
  // 2026-11-10: 前の root は「day より前に存在する最新の日」。穴は埋めない。
  // 2026-09-02 の「穴が 5 日間検出されなかった」は、連結と連続を分けて見る
  // chainContinuity と、GET の missingHeadDays・headFreshness で公開して防ぐ。
  const prevRoot = await latestRootBefore(db, day);
  const rootHash = createHash("sha256")
    .update(prevRoot ?? "genesis")
    .update("\n")
    .update(payload)
    .digest("hex");

  const existingRaw = await db.execute(sql`
    SELECT root_hash, anchored_tx, (sealed_payload IS NOT NULL) AS has_sealed FROM ledger_anchors WHERE day = ${day}
  `);
  const existing = (Array.isArray(existingRaw)
    ? existingRaw
    : (existingRaw as { rows?: unknown[] }).rows ?? []) as {
    root_hash: string;
    anchored_tx: string | null;
    has_sealed: boolean;
  }[];

  const laterExists = await hasLaterAnchor(db, day);
  if (existing.length === 0) {
    // 後ろに封印済みの日がある過去の日を、後から封印しない（穴埋めの禁止）。
    if (laterExists) {
      throw new Error(`anchorDay: ${day} より後の日が封印済み——過去の穴は埋めない（no_head_for_day として公開する）`);
    }
    await db.execute(sql`
      INSERT INTO ledger_anchors (day, root_hash, prev_root, entry_count, sealed_payload)
      VALUES (${day}, ${rootHash}, ${prevRoot}, ${count}, ${payload})
      ON CONFLICT (day) DO NOTHING
    `);
    return { day, rootHash, entryCount: count, status: "created" };
  }
  if (existing[0].root_hash === rootHash) {
    // root が一致する今のバイト列は、封印したときのバイト列そのもの。まだ残していなければここで残す。
    if (!existing[0].has_sealed) {
      await db.execute(sql`
        UPDATE ledger_anchors SET sealed_payload = ${payload} WHERE day = ${day} AND root_hash = ${rootHash} AND sealed_payload IS NULL
      `);
    }
    return { day, rootHash, entryCount: count, status: "unchanged" };
  }
  if (existing[0].anchored_tx || laterExists) {
    // 刻印済み、または後ろの日がこの root に繋がっている。現データとの食い違いは
    // 整合性イベントであり、書き換えない（書き換えると後ろの鎖が切れる）。
    return {
      day,
      rootHash: existing[0].root_hash,
      recomputedRoot: rootHash,
      entryCount: count,
      status: "conflict_frozen",
    };
  }
  // 鎖の先頭（後ろに日が無い）で未刻印なら、同日中の遅延到着行を取り込んで更新する。
  await db.execute(sql`
    UPDATE ledger_anchors SET root_hash = ${rootHash}, prev_root = ${prevRoot}, entry_count = ${count}, sealed_payload = ${payload}
    WHERE day = ${day}
  `);
  return { day, rootHash, entryCount: count, status: "updated" };
}

export type AnchorRow = {
  day: string;
  rootHash: string;
  prevRoot: string | null;
  entryCount: number;
  anchoredTx: string | null;
};

/** from= で頼める行の上限（1 日 1 行なので約 10 年分。day は主キーで、範囲の読み取りはその索引で済む）。 */
export const ANCHORS_FROM_MAX_ROWS = 3660;

/**
 * 新しい日から days 行（1〜366）。from（YYYY-MM-DD）を渡すと、その日から今までの行（新しい順・ANCHORS_FROM_MAX_ROWS まで）を返し、days は使わない。
 * from= は検証 CLI（cli/verify-proof.ts）が、刻む財布の全 tx を照らし始める日（2026-12-07）まで一覧を届かせるための口（366 行では約 1 年で届かなくなる）。
 */
export async function getAnchors(days: number, opts: { from?: string | null } = {}): Promise<AnchorRow[]> {
  const span = Math.min(Math.max(Math.trunc(days) || 0, 1), 366);
  const db = getDb();
  if (!db) return [];
  const from = opts.from ?? null;
  if (from !== null && !DAY_RE.test(from)) throw new Error(`getAnchors: not a YYYY-MM-DD day: ${from}`);
  const raw =
    from !== null
      ? await db.execute(sql`
    SELECT day, root_hash, prev_root, entry_count, anchored_tx
    FROM ledger_anchors WHERE day >= ${from} ORDER BY day DESC LIMIT ${ANCHORS_FROM_MAX_ROWS}
  `)
      : await db.execute(sql`
    SELECT day, root_hash, prev_root, entry_count, anchored_tx
    FROM ledger_anchors ORDER BY day DESC LIMIT ${span}
  `);
  const rows = (Array.isArray(raw) ? raw : (raw as { rows?: unknown[] }).rows ?? []) as Record<
    string,
    unknown
  >[];
  return rows.map((r) => ({
    day: String(r.day),
    rootHash: String(r.root_hash),
    prevRoot: r.prev_root === null ? null : String(r.prev_root),
    entryCount: Number(r.entry_count),
    anchoredTx: r.anchored_tx === null ? null : String(r.anchored_tx),
  }));
}

/**
 * ある日の検証の材料を、別々の場所から読む（2026-11-10 公平審査 3.8 の 6c-1）。
 *   payload   … その日の L1 行から作った正規化バイト列（公開ファイル /observatory/anchors/day と同じ）
 *   head      … ledger_anchors に封印した、その日の root と prev_root（公開ヘッド）
 *   chainRoot … 次に封印した日の prev_root（鎖がこの日の値として持っているもの）。次の日が無ければ null
 * どれか 1 つを他から写すと検証にならないので、関数は 3 つを混ぜずに返す。
 */
export type DayVerificationInputs = {
  day: string;
  /** 配るバイト列。封印時のバイト列があればそれ、無ければ今の行から作ったもの（payloadSource で区別）。 */
  payload: string;
  payloadSource: "sealed" | "current";
  /** 今の行から作ったバイト列（封印の後の変化を見るため）。 */
  currentPayload: string;
  entryCount: number;
  head: { day: string; rootHash: string; prevRoot: string | null } | null;
  chainRoot: string | null;
  chainRootDay: string | null;
};

export async function readDayVerificationInputs(db: Pick<Db, "execute">, day: string): Promise<DayVerificationInputs> {
  if (!DAY_RE.test(day)) throw new Error(`readDayVerificationInputs: not a YYYY-MM-DD day: ${day}`);
  const { payload: ledgerPayload, count } = await canonicalDayPayload(db, day);
  const anchorPayload = await anchorPayloadForDay(db, day, ledgerPayload);
  const headRaw = await db.execute(sql`SELECT day, root_hash, prev_root, sealed_payload FROM ledger_anchors WHERE day = ${day}`);
  const headRows = (Array.isArray(headRaw) ? headRaw : (headRaw as { rows?: unknown[] }).rows ?? []) as {
    day: string;
    root_hash: string;
    prev_root: string | null;
    sealed_payload: string | null;
  }[];
  const nextRaw = await db.execute(sql`
    SELECT day, prev_root FROM ledger_anchors WHERE day > ${day} ORDER BY day ASC LIMIT 1
  `);
  const nextRows = (Array.isArray(nextRaw) ? nextRaw : (nextRaw as { rows?: unknown[] }).rows ?? []) as {
    day: string;
    prev_root: string | null;
  }[];
  const head = headRows[0]
    ? {
        day: String(headRows[0].day),
        rootHash: String(headRows[0].root_hash),
        prevRoot: headRows[0].prev_root === null ? null : String(headRows[0].prev_root),
      }
    : null;
  const next = nextRows[0];
  const sealed = headRows[0]?.sealed_payload ?? null;
  return {
    day,
    payload: sealed ?? anchorPayload,
    payloadSource: sealed !== null ? "sealed" : "current",
    currentPayload: anchorPayload,
    entryCount: count,
    head,
    chainRoot: next && next.prev_root !== null ? String(next.prev_root) : null,
    chainRootDay: next ? String(next.day) : null,
  };
}

/**
 * 台帳の 1 行の指紋（2026-11-11 3.8 の 6c-4）。その日の公開ファイル（/anchors/day）の rows にある
 * 行オブジェクトを JSON.stringify したバイト列の sha256。第三者は公開ファイルを JSON.parse し、
 * 同じ id の行に同じ式をかければ、訂正が指した行の当時の中身を鍵なしで確かめられる。
 */
export function ledgerRowFingerprint(row: unknown): string {
  return createHash("sha256").update(JSON.stringify(row)).digest("hex");
}

/**
 * 訂正が指す台帳の行を、その日の正規化ペイロード（今の行。封印時のバイト列ではない）から読み、指紋を返す。行が無ければ null。
 * 公開では /anchors/day?view=current の同じ行と一致する。
 * 呼び手（訂正の POST）が渡した値ではなく、台帳そのものから取る。行は読むだけで変えない。
 */
export async function readLedgerRowFingerprint(
  db: Pick<Db, "execute">,
  day: string,
  rowId: string,
): Promise<string | null> {
  if (!DAY_RE.test(day)) return null;
  const { payload } = await canonicalDayPayload(db, day);
  const parsed = JSON.parse(payload) as { rows: Record<string, unknown>[] };
  const row = parsed.rows.find((r) => r.id === rowId);
  return row ? ledgerRowFingerprint(row) : null;
}
