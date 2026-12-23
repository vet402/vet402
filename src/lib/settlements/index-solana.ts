// ============================================================
// 経路 3（Solana）: 既知の payTo への USDC 受取を読む（§7.2 P0「Base + 1 非EVM」）。
//
// 受取先ごとに getSignaturesForAddress → getParsedTransaction で、USDC mint の
// トークン残高差分から (payer, payee, amount) を取る。RPC 実費が掛かるので
// 1 回の走査は payee 数・署名ページ数・締切で止める。
//
// 2026-09-02 敵対的監査 C1（構造欠陥・固定 LIMIT 40／until 無し／予算切れでも前進）:
//   - 受取先は「チェックポイントが古い順（未索引を先頭）」で 40 件ずつ回す。
//     走査した受取先は署名 0 件でもチェックポイントに触れて updated_at を進めるので、
//     全受取先が数回の走査で一巡する。
//   - 署名は保存済みの最新署名を `until` に、`before` でページングして取り切る。
//     チェックポイントは slot + 最新署名（indexer_checkpoints.last_cursor）。
//     旧行（slot だけ）は until 無しで読み、slot 以下を捨てる——後方互換。
//   - （2026-12-23 で置き換え: 下の「途中まで進める」）
//   - SOLANA_RPC_URL 未設定は公開 RPC へ黙って倒れず skipped を返す（fail-loud）。
//   - RPC/DB の失敗は数えるだけでなく理由をログに出す。
//
// 2026-09-15: 署名は受取人の**本体ではなく USDC 受取口座（ATA）**に問い合わせる。x402 の SVM exact
//   決済（TransferChecked）が口座一覧に載せるのは ATA だけで、本体は載らない（公開 RPC で実測:
//   本体の署名一覧に取引 0/3・ATA には 3/3、palmyr.ai の受取人1件の直近30日は本体 3 件／ATA 155 件）。
//   ATA の履歴は旧 scope（本体のカーソル）を引き継がず、新しい scope で最初から読む。
//
// 2026-12-23 途中まで進める: 旧版は予算切れの受取先のチェックポイントを一切進めず、走査も打ち切った。
//   新しい署名が 1,000 件を超える受取先（本番の 12Ec2c…）は毎回同じ所で切れて updated_at も進まず、
//   未索引の先頭に居座り、後ろの受取先も永久に回らなかった（本番の Solana 索引は 0 件）。
//   ページ上限に当たった受取先は 1,000 件より古い履歴を捨てて前進していた（取りこぼし）。
//   いまは「床（この署名以下は処理済み）＋窓（床より上で処理済みの連続区間 [resume..top]）」を
//   last_cursor に持ち、処理し終えた署名まで保存して、次回は窓の下端（before=resume, until=床）から続ける。
//   窓が床に届いたら top が新しい床になる。分けて読んでも 1 回で読んでも記帳の集合は同じ。
// ============================================================
import { sql } from "drizzle-orm";
import { PublicKey, type Connection } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@/lib/observatory/spl-token-lite";
import { getDb } from "@/lib/db/client";
import { getIndexerCheckpointWithCursor, setIndexerCheckpoint } from "@/lib/db/owner-index";
import { isMissingSchemaError } from "@/lib/db/pg-errors";
import { DISCOVERY_PAYEE_FRESH_DAYS } from "./discovery-payees";
import { payeeId as toPartyId } from "@/lib/ids/canonical";
import { SOLANA_MAINNET_CAIP2, SOLANA_USDC_MINT } from "@/lib/observatory/sol402-payer";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { resolveEndpointForSettlement } from "./ingest-payments";
import { loadWashClassifier, type WashClassifier } from "./context";
import { buildRow, rowsOf, upsertSettlement } from "./upsert";

export type SolanaIndexSummary = {
  chain: string;
  skipped?: string;
  payees: number;
  signatures: number;
  inserted: number;
  updated: number;
  errors: number;
  /** 時計の締切で走査を打ち切った（処理済みの署名までは保存済み・続きは次回）。 */
  budgetExhausted: boolean;
  /** 締切・ページ上限・未読の停止で、追いつき切らずに窓を残した受取先の数（次回その続きから読む）。 */
  partialPayees: number;
};

export const SOLANA_MAX_PAYEES_PER_RUN = 40;
export const SOLANA_MAX_SIGNATURES_PER_PAYEE = 25; // 1 ページの署名数
/** 1 受取先・1 走査で読むページ数の上限（25 × 40 = 1,000 署名）。超えた分は窓に残して次回その続きから読む。 */
export const SOLANA_MAX_PAGES_PER_PAYEE = 40;
/** getParsedTransaction が null／meta 無しのまま残った取引を進める閾値（RPC の索引遅れは数分、永久停止は避ける）。 */
export const SOLANA_UNPARSED_TX_MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** blockTime が無いときの代替: 走査中に見た最新 slot からの遅れ（おおよそ 24 時間分）。 */
export const SOLANA_UNPARSED_TX_MAX_SLOT_LAG = 216_000n;

type TokenBalance = { accountIndex: number; mint: string; owner?: string; uiTokenAmount: { amount: string } };

export type SolanaSignatureInfo = { signature: string; slot: number; err: unknown | null; blockTime?: number | null };

/**
 * null／meta 無しを永久に止めないための古さ判定。tx の blockTime → 署名一覧の blockTime → headSlot との slot 差の順。純関数。
 * headSlot はこの回の走査で、いまの署名を見る直前までに見た slot の最大（受取先の走査順で累積）。まだ回っていない受取先は含まない。
 * blockTime も headSlot でも決められないときは false（カーソルを越えず待つ）。
 */
export function isSolanaUnparsedTxStale(
  sig: SolanaSignatureInfo,
  tx: { blockTime?: number | null } | null,
  nowMs: number,
  headSlot: bigint | null,
): boolean {
  const blockTimeSec =
    tx?.blockTime != null && Number(tx.blockTime) > 0
      ? Number(tx.blockTime)
      : sig.blockTime != null && Number(sig.blockTime) > 0
        ? Number(sig.blockTime)
        : null;
  if (blockTimeSec !== null) return nowMs - blockTimeSec * 1000 > SOLANA_UNPARSED_TX_MAX_AGE_MS;
  if (headSlot !== null) return headSlot - BigInt(sig.slot) > SOLANA_UNPARSED_TX_MAX_SLOT_LAG;
  return false;
}

export type SolanaProcessSignatureOutcome = "skipped_failed" | "no_transfer" | "persisted" | "unreadable" | "unreadable_stale";

/** @solana/web3.js Connection のうち索引が使う 2 メソッド。テストでは偽物を注入する。 */
export type SolanaRpc = {
  getSignaturesForAddress(
    address: string,
    opts: { limit: number; before?: string; until?: string },
  ): Promise<SolanaSignatureInfo[]>;
  getParsedTransaction(signature: string): Promise<{
    blockTime?: number | null;
    meta: { preTokenBalances?: readonly TokenBalance[] | null; postTokenBalances?: readonly TokenBalance[] | null } | null;
  } | null>;
};

/**
 * lastSlot = 床の slot（旧形式の行は slot だけが床）。lastSignature = last_cursor の中身で、
 * 床の署名そのもの（従来どおり）か、窓を持つ `v2|床|resume|top|topSlot`（parseSolanaCursor）。
 */
export type SolanaCheckpoint = { lastSlot: bigint; lastSignature: string | null };

/** 床より上で処理済みの連続区間。resume = 処理した最も古い署名（次の before）。null は未処理（保存しない）。 */
export type SolanaWindow = { top: string; topSlot: bigint; resume: string | null };

const CURSOR_V2 = "v2";

/** last_cursor → 床と窓。旧形式（署名 1 つ・null）はそのまま床。base58 は `|` を含まない。純関数。 */
export function parseSolanaCursor(raw: string | null): { floor: string | null; window: SolanaWindow | null } {
  if (!raw) return { floor: null, window: null };
  const parts = raw.split("|");
  if (parts[0] !== CURSOR_V2) return { floor: raw, window: null };
  if (parts.length !== 5 || !parts[2] || !parts[3] || !/^\d+$/.test(parts[4])) {
    throw new Error(`solana cursor: malformed ${JSON.stringify(raw)}`);
  }
  return { floor: parts[1] || null, window: { resume: parts[2], top: parts[3], topSlot: BigInt(parts[4]) } };
}

/** 床と窓 → last_cursor。窓が無い（か未処理の）ときは従来どおり床の署名だけ。純関数。 */
export function formatSolanaCursor(floor: string | null, win: SolanaWindow | null): string | null {
  if (!win || !win.resume) return floor;
  return [CURSOR_V2, floor ?? "", win.resume, win.top, win.topSlot.toString()].join("|");
}

export type SolanaPayeeRow = { payTo: string; checkpointUpdatedAt: Date | null };

export type SolanaIndexDeps = {
  /** 受取人ごとに getSignaturesForAddress を掛ける口座。本番は USDC の ATA。導けなければ null。 */
  signatureAddressFor: (payee: string) => string | null;
  rpc: SolanaRpc;
  listPayees(): Promise<SolanaPayeeRow[]>;
  getCheckpoint(scope: string): Promise<SolanaCheckpoint | null>;
  setCheckpoint(scope: string, cp: SolanaCheckpoint): Promise<void>;
  persist(input: {
    signature: string;
    slot: number;
    payee: string;
    amount: string;
    payer: string | null;
    blockTime: Date | null;
  }): Promise<"inserted" | "updated">;
};

/** 残高差分から USDC の受取（payee owner）と支払元を取る。純関数。 */
export function extractUsdcTransfer(
  pre: readonly TokenBalance[],
  post: readonly TokenBalance[],
  payeeOwner: string,
  mint: string,
): { amount: string; payer: string | null } | null {
  const byIndex = (arr: readonly TokenBalance[]) => new Map(arr.filter((b) => b.mint === mint).map((b) => [b.accountIndex, b]));
  const preMap = byIndex(pre);
  const postMap = byIndex(post);
  let received = 0n;
  let payer: string | null = null;
  for (const [idx, p] of postMap) {
    const before = BigInt(preMap.get(idx)?.uiTokenAmount.amount ?? "0");
    const after = BigInt(p.uiTokenAmount.amount);
    const delta = after - before;
    if (delta > 0n && p.owner === payeeOwner) received += delta;
    if (delta < 0n && p.owner && p.owner !== payeeOwner) payer = p.owner;
  }
  if (received <= 0n) return null;
  return { amount: received.toString(), payer };
}

/** 未索引（チェックポイント無し）を先頭に、次にチェックポイントが古い順。同時刻は pay_to 順。純関数。 */
export function selectPayeesForRun(rows: readonly SolanaPayeeRow[], max = SOLANA_MAX_PAYEES_PER_RUN): string[] {
  return [...rows]
    .sort((a, b) => {
      const ta = a.checkpointUpdatedAt?.getTime() ?? -Infinity;
      const tb = b.checkpointUpdatedAt?.getTime() ?? -Infinity;
      if (ta !== tb) return ta < tb ? -1 : 1;
      return a.payTo < b.payTo ? -1 : a.payTo > b.payTo ? 1 : 0;
    })
    .slice(0, max)
    .map((r) => r.payTo);
}

/** 旧 scope: 受取人本体の署名一覧のカーソル（2026-09-15 まで）。ATA の履歴には流用しない。 */
export const SOLANA_LEGACY_OWNER_SCOPE_PREFIX = "settlements:solana:";
/** 現 scope: 受取人の USDC ATA の署名一覧のカーソル。 */
export const SOLANA_CHECKPOINT_SCOPE_PREFIX = "settlements:solana-usdc-ata:";
const scopeOf = (payee: string) => `${SOLANA_CHECKPOINT_SCOPE_PREFIX}${payee}`;

/** 受取人の USDC ATA（PDA の受取人も許す）。base58 の公開鍵でなければ null。純関数。 */
export function solanaUsdcTokenAccount(owner: string): string | null {
  try {
    return getAssociatedTokenAddressSync(new PublicKey(SOLANA_USDC_MINT), new PublicKey(owner), true).toBase58();
  } catch {
    return null;
  }
}

export async function runSolanaIndex(
  deps: SolanaIndexDeps,
  options: { budgetMs?: number; now?: () => number } = {},
): Promise<SolanaIndexSummary> {
  const summary: SolanaIndexSummary = {
    chain: SOLANA_MAINNET_CAIP2,
    payees: 0,
    signatures: 0,
    inserted: 0,
    updated: 0,
    errors: 0,
    budgetExhausted: false,
    partialPayees: 0,
  };
  const { budgetMs = 90_000, now = Date.now } = options;
  const startedAt = now();
  const overBudget = () => now() - startedAt > budgetMs;

  const processSignature = async (
    payee: string,
    s: SolanaSignatureInfo,
    ctx: { nowMs: number; headSlot: bigint | null },
  ): Promise<SolanaProcessSignatureOutcome> => {
    if (s.err) return "skipped_failed";
    summary.signatures++;
    let tx: Awaited<ReturnType<SolanaRpc["getParsedTransaction"]>>;
    try {
      tx = await deps.rpc.getParsedTransaction(s.signature);
    } catch (error) {
      summary.errors++;
      logServerErrorSafe(`settlements.index-solana.get_parsed payee=${payee} sig=${s.signature}`, error);
      // RPC 例外は古さに関係なく越えない（落ちている間の入金を捨てない）。他受取先はループを続ける。
      return "unreadable";
    }
    if (!tx?.meta) {
      summary.errors++;
      if (isSolanaUnparsedTxStale(s, tx, ctx.nowMs, ctx.headSlot)) {
        logServerErrorSafe(
          "settlements.index-solana.unparsed_stale",
          new Error(`payee ${payee}: skipping unreadable signature ${s.signature} (slot ${s.slot}) after ${SOLANA_UNPARSED_TX_MAX_AGE_MS}ms / slot lag`),
        );
        return "unreadable_stale";
      }
      return "unreadable";
    }
    const moved = extractUsdcTransfer(tx.meta.preTokenBalances ?? [], tx.meta.postTokenBalances ?? [], payee, SOLANA_USDC_MINT);
    if (!moved) return "no_transfer";
    // 配線が number に揃えるが、bigint が来ても落ちないよう本体でも Number に通す。
    const blockTime = tx.blockTime != null && Number(tx.blockTime) > 0 ? new Date(Number(tx.blockTime) * 1000) : null;
    const outcome = await deps.persist({ signature: s.signature, slot: s.slot, payee, amount: moved.amount, payer: moved.payer, blockTime });
    if (outcome === "inserted") summary.inserted++;
    else summary.updated++;
    return "persisted";
  };

  const payees = selectPayeesForRun(await deps.listPayees());
  summary.payees = payees.length;
  if (payees.length === 0) return { ...summary, skipped: "no_known_payees" };

  /** この回の走査でこれまでに見た署名の最大 slot（受取先ループの順で累積。まだ処理していない受取先の slot は入らない）。 */
  let runHeadSlot: bigint | null = null;

  for (const payee of payees) {
    if (overBudget()) {
      summary.budgetExhausted = true;
      break;
    }
    const scope = scopeOf(payee);
    try {
      const address = deps.signatureAddressFor(payee);
      if (!address) {
        // 導けない受取人は数えて後ろへ回す（先頭に居座って毎回の枠を食わない）
        summary.errors++;
        logServerErrorSafe("settlements.index-solana.no_token_account", new Error(`payee ${payee}: cannot derive USDC token account`));
        await deps.setCheckpoint(scope, { lastSlot: 0n, lastSignature: null });
        continue;
      }
      const cp = (await deps.getCheckpoint(scope)) ?? { lastSlot: 0n, lastSignature: null };
      const parsed = parseSolanaCursor(cp.lastSignature);

      // 状態: 床（floor）以下は処理済み。窓（win）があれば [win.resume .. win.top] も処理済みで、
      // 未処理は床と win.resume の間（両端を含まない）だけ。署名一覧は新しい順なので、
      // 窓は上（新しい側）から下へ 1 件ずつ伸ばし、処理した署名を resume に置く。
      let floor = parsed.floor;
      let floorSlot = cp.lastSlot;
      let win: SolanaWindow | null = parsed.window;
      // 前回の窓を閉じたら、その間に積まれた新しい署名をもう 1 窓だけ読む（定常時は 1 ページで済む）。
      let readFreshAfterClose = win !== null;
      let dirty = false;
      let pages = 0;
      let cut = false;
      let pageCapped = false;
      let unreadableStopped = false;
      const save = async () => {
        await deps.setCheckpoint(scope, { lastSlot: floorSlot, lastSignature: formatSolanaCursor(floor, win) });
        dirty = false;
      };

      try {
        scan: while (true) {
          if (pages >= SOLANA_MAX_PAGES_PER_PAYEE) {
            pageCapped = true;
            break;
          }
          if (overBudget()) {
            cut = true;
            break;
          }
          const page = await deps.rpc.getSignaturesForAddress(address, {
            limit: SOLANA_MAX_SIGNATURES_PER_PAYEE,
            before: win?.resume ?? undefined,
            until: floor ?? undefined,
          });
          pages++;
          let reachedFloor = false;
          for (const s of page) {
            // 旧形式（slot だけ・署名なし）の床は until が使えないので slot で止める。
            if (floor === null && BigInt(s.slot) <= floorSlot) {
              reachedFloor = true;
              break;
            }
            if (overBudget()) {
              cut = true;
              break scan;
            }
            const slotBn = BigInt(s.slot);
            if (runHeadSlot === null || slotBn > runHeadSlot) runHeadSlot = slotBn;
            if (!win) win = { top: s.signature, topSlot: slotBn, resume: null };
            const sigOutcome = await processSignature(payee, s, { nowMs: now(), headSlot: runHeadSlot });
            if (sigOutcome === "unreadable") {
              unreadableStopped = true;
              dirty = true;
              try {
                await save();
              } catch (error) {
                summary.errors++;
                logServerErrorSafe(`settlements.index-solana.checkpoint payee=${payee}`, error);
              }
              break scan;
            }
            win.resume = s.signature;
            dirty = true;
          }
          if (reachedFloor || page.length < SOLANA_MAX_SIGNATURES_PER_PAYEE) {
            // 窓が床まで届いた: 窓の先頭が新しい床。署名 0 件でも触れて updated_at を進める（飢餓防止）。
            if (win) {
              floor = win.top;
              if (win.topSlot > floorSlot) floorSlot = win.topSlot;
              win = null;
            }
            dirty = true;
            if (!readFreshAfterClose) break;
            readFreshAfterClose = false;
            continue;
          }
          // ページの区切りごとに保存する（関数ごと落ちても、処理済みの分は次回読み直さない）。
          if (dirty) await save();
        }
      } finally {
        // 予算切れ・ページ上限・RPC の失敗のどれでも、処理し終えた署名までは進める。
        if (dirty) {
          try {
            await save();
          } catch (error) {
            summary.errors++;
            logServerErrorSafe(`settlements.index-solana.checkpoint payee=${payee}`, error);
          }
        }
      }
      if (cut || pageCapped || unreadableStopped) summary.partialPayees++;
      if (cut) {
        summary.budgetExhausted = true;
        break;
      }
      if (pageCapped) {
        logServerErrorSafe(
          "settlements.index-solana.page_cap",
          new Error(`payee ${payee}: more than ${SOLANA_MAX_PAGES_PER_PAYEE * SOLANA_MAX_SIGNATURES_PER_PAYEE} signatures this run; resuming from the saved window next run`),
        );
      }
    } catch (error) {
      summary.errors++;
      logServerErrorSafe(`settlements.index-solana payee=${payee}`, error);
    }
  }
  return summary;
}

/**
 * 索引の受取人 = カタログの全 accept の Solana 受取人（先頭だけでなく）∪ カタログ外の discovery（14 日以内）。
 * x402_discovery_payees が未作成（DDL 前のデプロイ）ならカタログだけで返す。
 */
export async function listSolanaPayees(db: NonNullable<ReturnType<typeof getDb>>): Promise<SolanaPayeeRow[]> {
  // 受取人 = カタログの全 accept の Solana 受取人（先頭だけでなく）∪ カタログ外の discovery（14 日以内）。
  const toRows = (raw: unknown) =>
    rowsOf<{ pay_to: string; updated_at: string | Date | null }>(raw).map((r) => ({
      payTo: r.pay_to,
      checkpointUpdatedAt: r.updated_at ? new Date(r.updated_at) : null,
    }));
  const catalogPayees = sql`
    SELECT DISTINCT a->>'payTo' AS pay_to
    FROM x402_endpoints e
    CROSS JOIN LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(e.raw_accepts) = 'array' THEN e.raw_accepts ELSE '[]'::jsonb END
    ) a
    WHERE e.status = 'active'
      AND (a->>'network' = ${SOLANA_MAINNET_CAIP2} OR lower(a->>'network') IN ('solana', 'solana-mainnet'))
      AND a->>'payTo' IS NOT NULL AND a->>'payTo' !~ '^0x'
    UNION
    SELECT pay_to FROM x402_endpoints
    WHERE network = ${SOLANA_MAINNET_CAIP2} AND pay_to IS NOT NULL AND status = 'active'`;
  try {
    return toRows(
      await db.execute(sql`
        WITH p AS (
          ${catalogPayees}
          UNION
          SELECT pay_to FROM x402_discovery_payees
          WHERE chain = ${SOLANA_MAINNET_CAIP2}
            AND last_seen_at > now() - make_interval(days => ${DISCOVERY_PAYEE_FRESH_DAYS})
        )
        SELECT p.pay_to, c.updated_at
        FROM p
        LEFT JOIN indexer_checkpoints c ON c.scope = ${SOLANA_CHECKPOINT_SCOPE_PREFIX} || p.pay_to
      `),
    );
  } catch (error) {
    if (!isMissingSchemaError(error)) throw error;
    // x402_discovery_payees が未作成（DDL 前のデプロイ）: カタログだけで続ける
    return toRows(
      await db.execute(sql`
        WITH p AS (${catalogPayees})
        SELECT p.pay_to, c.updated_at
        FROM p
        LEFT JOIN indexer_checkpoints c ON c.scope = ${SOLANA_CHECKPOINT_SCOPE_PREFIX} || p.pay_to
      `),
    );
  }
}

/** 本番の Connection を索引が使う 2 メソッドに包む。 */
export function solanaIndexRpcFrom(conn: Connection): SolanaRpc {
  return {
    getSignaturesForAddress: async (address, opts) => {
      const list = await conn.getSignaturesForAddress(new PublicKey(address), opts, "confirmed");
      return list.map((s) => ({
        signature: s.signature,
        slot: Number(s.slot),
        err: s.err,
        blockTime: s.blockTime != null ? Number(s.blockTime) : null,
      }));
    },
    // web3.js v3 は blockTime を bigint で返す（2026-12-22: 12/19 の v3 化から `blockTime * 1000` が
    // Cannot mix BigInt で全受取先が落ちていた）。索引へ渡す前に number に揃える。
    // v1 取引（SIMD-0385）は maxSupportedTransactionVersion: 0 だと RPC が拒む。索引は meta の残高しか読まないので 1 まで受け取る。
    getParsedTransaction: async (signature) => {
      const tx = await conn.getParsedTransaction(signature, { maxSupportedTransactionVersion: 1, commitment: "confirmed" });
      if (!tx) return null;
      return {
        blockTime: tx.blockTime != null ? Number(tx.blockTime) : null,
        meta: tx.meta
          ? { preTokenBalances: tx.meta.preTokenBalances ?? null, postTokenBalances: tx.meta.postTokenBalances ?? null }
          : null,
      };
    },
  };
}

/** 本番配線: DB と @solana/web3.js を runSolanaIndex へ差し込む。 */
export async function indexSolana(
  options: { budgetMs?: number; classifier?: WashClassifier; now?: () => number } = {},
): Promise<SolanaIndexSummary> {
  const base: SolanaIndexSummary = {
    chain: SOLANA_MAINNET_CAIP2,
    payees: 0,
    signatures: 0,
    inserted: 0,
    updated: 0,
    errors: 0,
    budgetExhausted: false,
    partialPayees: 0,
  };
  if (process.env.OBSERVATORY_SOLANA_INDEX_ENABLED === "false") return { ...base, skipped: "disabled" };
  const rpcUrl = process.env.SOLANA_RPC_URL;
  if (!rpcUrl) return { ...base, skipped: "solana_rpc_unset" };
  const db = getDb();
  if (!db) throw new Error("indexSolana: DATABASE_URL is not configured");

  const { Connection } = await import("@solana/web3.js");
  const conn = new Connection(rpcUrl, "confirmed");
  const classifier = options.classifier ?? (await loadWashClassifier());

  const deps: SolanaIndexDeps = {
    signatureAddressFor: solanaUsdcTokenAccount,
    rpc: solanaIndexRpcFrom(conn),
    async listPayees() {
      return listSolanaPayees(db);
    },
    async getCheckpoint(scope) {
      const row = await getIndexerCheckpointWithCursor(scope);
      return row ? { lastSlot: row.lastBlock, lastSignature: row.lastCursor } : null;
    },
    async setCheckpoint(scope, cp) {
      await setIndexerCheckpoint(scope, cp.lastSlot, undefined, cp.lastSignature);
    },
    async persist(input) {
      const resolved = await resolveEndpointForSettlement(db, {
        chain: SOLANA_MAINNET_CAIP2,
        payee: input.payee,
        amount: input.amount,
        asset: SOLANA_USDC_MINT,
        blockTime: input.blockTime,
        resourceUrl: null,
      });
      const washFlag = await classifier.classify({
        payerId: input.payer ? toPartyId(SOLANA_MAINNET_CAIP2, input.payer) : null,
        payeeId: toPartyId(SOLANA_MAINNET_CAIP2, input.payee),
        blockTime: input.blockTime,
      });
      const row = buildRow(
        {
          chain: SOLANA_MAINNET_CAIP2,
          txHash: input.signature,
          asset: SOLANA_USDC_MINT,
          amount: input.amount,
          payer: input.payer,
          payee: input.payee,
          blockTime: input.blockTime,
          source: "chain_index",
          raw: { slot: input.slot },
        },
        { attribution: resolved.attribution, washFlag, resourceId: resolved.resourceId, endpointId: resolved.endpointId },
      );
      return upsertSettlement(row);
    },
  };
  return runSolanaIndex(deps, options);
}
