// ============================================================
// BLOCK の理由が出力の照合（l2_mismatch）の時、その根拠の購入 1 行から鍵を読む（2026-12-29）。
// 根拠の購入は check の evidence が名指しする（同じ URL の別の掲載の購入のこともある）。伏せている購入は読まない（publicPurchaseVisible）。
// 出力の照合でない BLOCK と、BLOCK でない判定では、DB を読まない。読めない時は null（文は鍵なしで出す）。
// 鍵の読みは、判定の読みと合わせて 1 つの時間の枠（BLOCK_FIX_TIMEOUT_MS）に収める。超えたら鍵なしの文で出す。
// 入口: readL2Keys、readBlockFixes、readListingVerdicts。
// ============================================================
import { and, eq, sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { x402Endpoints, x402L1Purchases } from "@/lib/db/schema";
import { blockFixesOf, l2KeyReadingOf, type BlockFix, type L2KeyReading } from "@/lib/sellers/block-fix";
import { textListingsOf, type ListingVerdict } from "@/lib/sellers/host-text";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import type { CheckJson } from "@/lib/verdict/fetch-check";
import { RECORD_PAGE_CHECK_TIMEOUT_MS, readRecordPageCheck } from "@/lib/verdict/record-page-check";
import { publicPurchaseVisible } from "./blind";

const PURCHASES_OF = /\/observatory\/endpoints\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\/purchases$/i;

/** 判定の読みを始めてから、鍵を読み終えるまでの上限。 */
export const BLOCK_FIX_TIMEOUT_MS = RECORD_PAGE_CHECK_TIMEOUT_MS;
export const blockFixDeadline = () => Date.now() + BLOCK_FIX_TIMEOUT_MS;

/** deadline（epoch ミリ秒）までに読めなければ null。 */
export async function readL2Keys(check: CheckJson | null, deadline: number): Promise<L2KeyReading | null> {
  const left = deadline - Date.now();
  if (left <= 0) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), left);
  });
  return Promise.race([queryL2Keys(check), late]).finally(() => clearTimeout(timer));
}

async function queryL2Keys(check: CheckJson | null): Promise<L2KeyReading | null> {
  if (check?.recommendation !== "BLOCK") return null;
  const evidence = check.reasons?.find((r) => r.code === "l2_mismatch" && r.effect === "sets_block")?.evidence ?? [];
  const endpointId = evidence.map((e) => (e.kind === "purchase" ? PURCHASES_OF.exec(e.url ?? "")?.[1] : undefined)).find(Boolean);
  const txHash = evidence.find((e) => e.kind === "tx")?.id;
  const db = getDb();
  if (!endpointId || !txHash || !db) return null;
  try {
    const meta = x402L1Purchases.rawResponseMeta;
    const [row] = await db
      .select({
        attemptedAt: x402L1Purchases.attemptedAt,
        l2: sql<unknown>`CASE WHEN jsonb_typeof(${meta}) = 'object' THEN ${meta}->'l2' END`,
        bodyHead: sql<string | null>`CASE WHEN jsonb_typeof(${meta}) = 'object' THEN left(${meta}->>'bodyHead', 500) END`,
        contentType: sql<string | null>`CASE WHEN jsonb_typeof(${meta}) = 'object' THEN left(${meta}->>'contentType', 60) END`,
        declaredSchema: x402Endpoints.declaredSchema,
      })
      .from(x402L1Purchases)
      .innerJoin(x402Endpoints, eq(x402Endpoints.id, x402L1Purchases.endpointId))
      .where(and(eq(x402L1Purchases.endpointId, endpointId), eq(x402L1Purchases.txHash, txHash), sql`${sql.raw(publicPurchaseVisible("x402_l1_purchases"))}`))
      .limit(1);
    return row?.attemptedAt ? l2KeyReadingOf({ ...row, attemptedAt: row.attemptedAt }) : null;
  } catch (error) {
    logServerErrorSafe("block-fix.keys", error);
    return null;
  }
}

export async function readBlockFixes(check: CheckJson | null, endpointId: string, deadline: number, probeDetail: string | null = null): Promise<BlockFix[]> {
  return blockFixesOf({ check, endpointId, keys: await readL2Keys(check, deadline), probeDetail });
}

/** /sellers/<host> の文字に載せる掲載の判定。記録の頁のカードと同じ読みで、1 件が読めなくても、その行だけ NOT CHECKED にする。 */
export async function readListingVerdicts(
  data: Parameters<typeof textListingsOf>[0],
  { readCheck = readRecordPageCheck, readFixes = readBlockFixes }: { readCheck?: typeof readRecordPageCheck; readFixes?: typeof readBlockFixes } = {},
): Promise<Map<string, ListingVerdict>> {
  const deadline = blockFixDeadline();
  const rows = await Promise.all(
    textListingsOf(data).map(async ({ url, method, endpointId }): Promise<[string, ListingVerdict]> => {
      const check = await readCheck(url, { observatoryId: endpointId, method: method ?? undefined });
      return [endpointId, { word: check ? (check.recommendation ?? "NO VERDICT") : null, fixes: await readFixes(check, endpointId, deadline) }];
    }),
  );
  return new Map(rows);
}
