// ============================================================
// 同意した鍵の Celo 判定を 1 件ずつ残す（decision_log_entries）。
// 日別の件数（decision_usage_daily・hook_usage_daily・batch_count）と同じ条件・同じ回数だけ。
// 応答の後に書く。失敗・表が無いときは捨てる。判定の応答は変えない。ログに URL・鍵・受取先を出さない。
// ============================================================
import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { isMissingSchemaError } from "@/lib/db/pg-errors";
import { storedResourceUrl } from "@/lib/safepay-reports/intake";
import { runAfterResponse } from "@/lib/util/after-response";
import { logAndSwallowSafe } from "@/lib/util/log-safe";
import { UUID_RE } from "@/lib/validation/uuid";
import { decisionUsageChainOfFresh200, usageChainOf } from "@/lib/api/decision-usage";

export const DECISION_LOG_CHAIN = "eip155:42220" as const;

export type DecisionLogEntryKind = "check" | "decision" | "resource_decision" | "batch" | "presign";

export type DecisionLogVerdict = "ALLOW" | "WARN" | "BLOCK";

const FRESH_VERDICTS = new Set<string>(["ALLOW", "WARN", "BLOCK"]);

export function decisionLogKeyHash(apiKeyId: string): string {
  return createHash("sha256").update(`vet402-decision-log:${apiKeyId}`, "utf8").digest("hex");
}

/** クエリ・#・user:pass を落とした seller URL。絶対 http(s) だけ。 */
export function decisionLogSellerUrl(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  try {
    const u = new URL(trimmed);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    if (u.username !== "" || u.password !== "") {
      u.username = "";
      u.password = "";
    }
    return storedResourceUrl(u.toString());
  } catch {
    return null;
  }
}

function normalizePayTo(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const t = value.trim();
  return t === "" ? null : t;
}

function uniqueRecordPayTos(row: Record<string, unknown>): string[] {
  const set = new Set<string>();
  const catalog = normalizePayTo(row.catalog_pay_to);
  if (catalog) set.add(catalog);
  const byNet = row.verified_pay_to_by_network;
  if (Array.isArray(byNet)) {
    for (const item of byNet) {
      if (item && typeof item === "object") {
        const p = normalizePayTo((item as { pay_to?: unknown }).pay_to);
        if (p) set.add(p);
      }
    }
  }
  const flags = row.pay_to_flags;
  if (Array.isArray(flags)) {
    for (const item of flags) {
      if (item && typeof item === "object") {
        const p = normalizePayTo((item as { pay_to?: unknown }).pay_to);
        if (p) set.add(p);
      }
    }
  }
  return [...set];
}

/** 判定本文から記録用の pay_to を 1 つ選ぶ（無ければ null）。呼び出し側が渡した受取先を最優先。 */
export function decisionLogPayTo(body: unknown, callerPayTo?: string | null): string | null {
  const fromCaller = normalizePayTo(callerPayTo);
  if (fromCaller) return fromCaller;
  if (typeof body !== "object" || body === null) return null;
  const row = body as Record<string, unknown>;
  const terms = row.verified_terms;
  if (terms && typeof terms === "object" && terms !== null) {
    const fromTerms = normalizePayTo((terms as { pay_to?: unknown }).pay_to);
    if (fromTerms) return fromTerms;
  }
  const uniques = uniqueRecordPayTos(row);
  if (uniques.length === 1) return uniques[0]!;
  return null;
}

/** 目録の canonical_url を記録用 seller URL にする。無ければ null。 */
export function decisionLogCanonicalSellerUrl(body: unknown): string | null {
  if (typeof body !== "object" || body === null) return null;
  const raw = (body as { canonical_url?: unknown }).canonical_url;
  if (typeof raw !== "string") return null;
  return decisionLogSellerUrl(raw);
}

/** presign の challenge.accepts から、今回の網に合う呼び出し側の payTo / pay_to。 */
export function decisionLogPayToFromPresignRequest(body: unknown, network: string | undefined): string | null {
  if (typeof body !== "object" || body === null) return null;
  const challenge = (body as { challenge?: unknown }).challenge;
  if (typeof challenge !== "object" || challenge === null) return null;
  const accepts = (challenge as { accepts?: unknown }).accepts;
  if (!Array.isArray(accepts)) return null;
  const want = usageChainOf(network ?? "") ?? network ?? "";
  const payTos: string[] = [];
  for (const accept of accepts) {
    if (typeof accept !== "object" || accept === null) continue;
    const row = accept as { network?: unknown; pay_to?: unknown; payTo?: unknown };
    const net = typeof row.network === "string" ? row.network : "";
    const chain = usageChainOf(net) ?? net;
    if (want && chain && chain !== want) continue;
    const p = normalizePayTo(row.pay_to ?? row.payTo);
    if (p) payTos.push(p);
  }
  const unique = [...new Set(payTos)];
  if (unique.length === 1) return unique[0]!;
  if (unique.length === 0 && payTos.length === 0 && accepts.length === 1) {
    const only = accepts[0];
    if (only && typeof only === "object") {
      return normalizePayTo((only as { pay_to?: unknown; payTo?: unknown }).pay_to ?? (only as { payTo?: unknown }).payTo);
    }
  }
  return unique.length === 1 ? unique[0]! : null;
}

export function decisionLogVerdict(body: unknown): DecisionLogVerdict | null {
  if (typeof body !== "object" || body === null) return null;
  const row = body as { recommendation?: unknown; not_in_catalog?: unknown };
  if (row.not_in_catalog === true) return null;
  const rec = row.recommendation;
  return typeof rec === "string" && FRESH_VERDICTS.has(rec) ? (rec as DecisionLogVerdict) : null;
}

export type DecisionLogWrite = {
  apiKeyId: string;
  chain: string;
  sellerUrl: string;
  verdict: DecisionLogVerdict;
  entry: DecisionLogEntryKind;
  payTo?: string | null;
  decidedAt?: Date;
};

function chainCountsForLog(chain: string): boolean {
  const stored = usageChainOf(chain);
  return stored === DECISION_LOG_CHAIN;
}

/** GET check / GET decision?url= と同じ新鮮さ。chain が空なら書かない。 */
export function decisionLogFromFreshCheck200(
  body: unknown,
  network: string | undefined,
  replay: boolean,
): Omit<DecisionLogWrite, "apiKeyId" | "sellerUrl" | "entry"> | null {
  if (replay) return null;
  const chain = decisionUsageChainOfFresh200(body, network, false);
  if (!chain || !chainCountsForLog(chain)) return null;
  const verdict = decisionLogVerdict(body);
  if (!verdict) return null;
  return { chain, verdict, payTo: decisionLogPayTo(body, undefined) };
}

/** POST presign 200（hook と同じ recommendation 規則）。 */
export function decisionLogFromPresign200(body: unknown, network: string | undefined): Omit<DecisionLogWrite, "apiKeyId" | "sellerUrl" | "entry"> | null {
  const chain = usageChainOf(network ?? "");
  if (!chain || !chainCountsForLog(chain)) return null;
  const verdict = decisionLogVerdict(body);
  if (!verdict) return null;
  return { chain, verdict, payTo: decisionLogPayTo(body, undefined) };
}

/** resources/{id}/decision の鍵あり成功（replay でない）。 */
export function decisionLogFromResourceDecision(
  body: unknown,
  listingNetwork: string | undefined,
): Omit<DecisionLogWrite, "apiKeyId" | "sellerUrl" | "entry"> | null {
  const chain = usageChainOf(listingNetwork ?? "");
  if (!chain || !chainCountsForLog(chain)) return null;
  const verdict = decisionLogVerdict(body);
  if (!verdict) return null;
  return { chain, verdict, payTo: decisionLogPayTo(body, undefined) };
}

async function insertDecisionLogRow(row: DecisionLogWrite): Promise<void> {
  let db: ReturnType<typeof getDb>;
  try {
    db = getDb();
  } catch (error) {
    logAndSwallowSafe("decision_log.record")(error);
    return;
  }
  if (!db) return;
  if (!UUID_RE.test(row.apiKeyId)) return;
  const seller = decisionLogSellerUrl(row.sellerUrl);
  if (!seller) return;
  const decidedAt = (row.decidedAt ?? new Date()).toISOString();
  const keyHash = decisionLogKeyHash(row.apiKeyId);
  const payTo = row.payTo ?? null;
  try {
    await db.execute(sql`
      INSERT INTO decision_log_entries (decided_at, api_key_id, key_hash, chain, seller_url, pay_to, verdict, entry)
      SELECT ${decidedAt}::timestamptz, ${row.apiKeyId}::uuid, ${keyHash}, ${row.chain}, ${seller}, ${payTo}, ${row.verdict}, ${row.entry}
      WHERE EXISTS (
        SELECT 1 FROM decision_log_consents c
        WHERE c.api_key_id = ${row.apiKeyId}::uuid AND c.chain = ${DECISION_LOG_CHAIN}
        FOR SHARE
      )
    `);
  } catch (error) {
    if (isMissingSchemaError(error)) return;
    logAndSwallowSafe("decision_log.record")(error);
  }
}

export function recordDecisionLog(row: DecisionLogWrite): void {
  try {
    
    runAfterResponse(() => insertDecisionLogRow(row));
  } catch (error) {
    logAndSwallowSafe("decision_log.schedule")(error);
  }
}

export async function persistDecisionLog(row: DecisionLogWrite): Promise<void> {
  try {
    
    await insertDecisionLogRow(row);
  } catch (error) {
    logAndSwallowSafe("decision_log.record")(error);
  }
}

export function recordDecisionLogBatch(rows: readonly DecisionLogWrite[]): void {
  try {
    if (rows.length === 0) return;
    runAfterResponse(async () => {
      for (const row of rows) {
        try {
          await insertDecisionLogRow(row);
        } catch (error) {
          logAndSwallowSafe("decision_log.batch_row")(error);
        }
      }
    });
  } catch (error) {
    logAndSwallowSafe("decision_log.batch_schedule")(error);
  }
}