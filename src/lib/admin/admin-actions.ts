// ============================================================
// 管理操作の記録（2026-12-08 監査 round 2・F セキュリティ「追記だけの admin_actions 表」）。
//
// ADMIN_SECRET で通る経路のうち実際に書き込むもの（spending-halt の POST、global-lists の POST / DELETE）が、
// 操作が成功した後に 1 行足す。表は追記だけ（UPDATE・DELETE・TRUNCATE はトリガで拒む。
// scripts/sql/2026-12-08-admin-actions.sql）。
//
// 決まり:
//  - 記録の失敗で管理操作を失敗させない。特に支出の停止は、記録の表が無くても止まらなければならない。
//    失敗は logServerErrorSafe で残し、呼び手は応答に admin_action_logged: false を載せる（黙らない）。
//  - 「誰」は運用者が名乗った名前（body.by）。鍵は ADMIN_SECRET 1 本なので、本人の証明ではない。
//    その代わり、どこから来たかを IP の鍵つきハッシュで残す（生の IP は置かない）。
// ============================================================
import { createHmac, hkdfSync } from "node:crypto";
import type { NextRequest } from "next/server";
import { sql } from "drizzle-orm";
import { getClientIp } from "@/lib/api/ip-rate-limit";
import { getDb } from "@/lib/db/client";
import { logServerErrorSafe } from "@/lib/util/log-safe";

export const ADMIN_ACTIONS = ["spending_halt.set", "global_blacklist.add", "global_blacklist.remove"] as const;
export type AdminActionName = (typeof ADMIN_ACTIONS)[number];

/** 名乗りが無いときの actor。spending-halt の updated_by の既定と同じ。 */
export const DEFAULT_ADMIN_ACTOR = "admin";

/** body.by を actor に直す。空・文字列でないものは既定に倒す。表の CHECK（1〜100 字）に合わせて切る。 */
export function adminActorFrom(raw: unknown): string {
  if (typeof raw !== "string") return DEFAULT_ADMIN_ACTOR;
  const trimmed = raw.trim().slice(0, 100);
  return trimmed.length > 0 ? trimmed : DEFAULT_ADMIN_ACTOR;
}

function ipHashKey(): Buffer | null {
  const material = process.env.API_KEY_PEPPER?.trim();
  if (!material) return null;
  return Buffer.from(hkdfSync("sha256", material, "", "vet402/admin-actions/ip-hash/v1", 32));
}

/** 運用者の IP の鍵つきハッシュ（先頭 32 桁）。鍵（API_KEY_PEPPER）が無ければ残さない。 */
export function adminIpHash(ip: string): string | null {
  const key = ipHashKey();
  if (!key || !ip || ip === "unknown") return null;
  return createHmac("sha256", key).update(`ip|${ip}`).digest("hex").slice(0, 32);
}

export type AdminActionInput = {
  action: AdminActionName;
  actor: string;
  target: string;
  detail: Record<string, unknown>;
  request: NextRequest;
};

/**
 * 1 行足す。足せたら true。DB が無い・表が無い・どんな失敗でも false を返し、例外は投げない。
 */
export async function recordAdminAction(input: AdminActionInput): Promise<boolean> {
  try {
    const db = getDb();
    if (!db) return false;
    const actor = adminActorFrom(input.actor);
    const target = input.target.trim().slice(0, 200);
    if (!target) return false;
    const ipHash = adminIpHash(getClientIp(input.request));
    await db.execute(sql`
      INSERT INTO admin_actions (actor, action, target, detail, ip_hash)
      VALUES (${actor}, ${input.action}, ${target}, ${JSON.stringify(input.detail)}::jsonb, ${ipHash})
    `);
    return true;
  } catch (error) {
    logServerErrorSafe("admin.actions.write", error);
    return false;
  }
}
