// ============================================================
// 購入の番号の 2 つの形を 1 つ（x402_l1_purchases.id の uuid）にそろえる。
// 入口: parsePurchaseRef、purchaseUuidOf。
//   uuid                … receipts・evidence・export.csv の purchase_id
//   <CAIP-2>:<tx>       … check・decision の purchase_id（src/lib/ids/canonical.ts の purchaseId）
// 後の形は一意索引 x402_l1_purchases_tx_unique (network, lower(tx_hash)) で 1 行を引く。uuid では DB を読まない。
// ============================================================
import { sql } from "drizzle-orm";
import type { getDb } from "@/lib/db/client";
import { publicPurchaseVisible } from "@/lib/observatory/blind";
import { toCaip2 } from "@/lib/observatory/chains";
import { rowsOf } from "@/lib/settlements/upsert";
import { UUID_RE } from "@/lib/validation/uuid";

type Exec = Pick<NonNullable<ReturnType<typeof getDb>>, "execute">;

export type PurchaseRef = { kind: "uuid"; id: string } | { kind: "tx"; network: string; tx: string };

const NETWORK = /^[a-z0-9-]{3,8}:[-_a-zA-Z0-9]{1,64}$/;
const HEX_TX = /^(?:0x)?[0-9a-fA-F]{64}$/;
const OTHER_TX = /^[A-Za-z0-9@._-]{20,128}$/;

export function parsePurchaseRef(raw: string): PurchaseRef | null {
  let id: string;
  try {
    id = decodeURIComponent(raw).trim();
  } catch {
    return null;
  }
  if (UUID_RE.test(id)) return { kind: "uuid", id: id.toLowerCase() };
  const at = id.lastIndexOf(":");
  if (at <= 0) return null;
  const network = toCaip2(id.slice(0, at)) ?? id.slice(0, at);
  const tx = id.slice(at + 1);
  if (!NETWORK.test(network)) return null;
  if (network.startsWith("eip155:") ? !/^0x[0-9a-fA-F]{64}$/.test(tx) : !HEX_TX.test(tx) && !OTHER_TX.test(tx)) return null;
  return { kind: "tx", network, tx };
}

/** 公開してよい購入の uuid。無ければ null（まだ公開していない購入も「無い」と同じ答え）。 */
export async function purchaseUuidOf(db: Exec, ref: PurchaseRef): Promise<string | null> {
  if (ref.kind === "uuid") return ref.id;
  const rows = rowsOf<{ id: string; tx_hash: string }>(
    await db.execute(sql`
      SELECT p.id::text AS id, p.tx_hash
      FROM x402_l1_purchases p
      WHERE p.tx_hash IS NOT NULL
        AND p.network = ${ref.network}
        AND lower(p.tx_hash) = lower(${ref.tx})
        AND ${sql.raw(publicPurchaseVisible("p"))}
      LIMIT 1
    `),
  );
  const row = rows[0];
  // hex は大小どちらでも同じ取引。base58 は大小で別の取引なので、そのまま一致した時だけ。
  if (!row || (!HEX_TX.test(ref.tx) && row.tx_hash !== ref.tx)) return null;
  return row.id;
}
