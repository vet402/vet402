import { NextRequest, NextResponse } from "next/server";
import { authorizeCron } from "@/lib/cron/auth";
// 2026-09-29 会計監査 7 周目（低）: acquireLease は取得の例外で「取れた」を返す。取れたと確かめられたときだけ走る。
import { acquireLeaseFailClosed } from "@/lib/cron/lease-fail-closed";
import { runL1Batch } from "@/lib/observatory/l1-runner";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";

// vet402 Observatory L1 — daily paid-purchase batch (design §5 W3).
// The weekly full sweep of the real-demand set emerges from the daily $25
// budget, not from a scheduler: each firing walks the highest-demand
// endpoints not purchased in the last 6 days and stops at the budget line.
// Dark-launch safe: with OBSERVATORY_L1_ENABLED unset or the wallet key
// absent, the batch refuses before any network traffic (tested).
// 2026-12-26 ownchain-turn: ?lane=own_chain で own_chain 枠だけを買う専用回（普段の回と同じ lease）。
export const maxDuration = 300;

/** cron の lane 引数。無しは普段の回。own_chain が 1 つだけなら専用回。それ以外は invalid。 */
export function resolveL1PurchaseLane(searchParams: URLSearchParams): "daily" | "own_chain" | "invalid" {
  const lanes = searchParams.getAll("lane");
  if (lanes.length === 0) return "daily";
  if (lanes.length === 1 && lanes[0] === "own_chain") return "own_chain";
  return "invalid";
}

export async function GET(request: NextRequest) {
  if (!authorizeCron(request)) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }

  const laneMode = resolveL1PurchaseLane(request.nextUrl.searchParams);
  if (laneMode === "invalid") {
    return NextResponse.json({ ok: false, error: "invalid_lane" }, { status: 400 });
  }

  // 2026-08-24 監査: バッチ全体の排他。予約SQLは単一文で原子的なので日次上限
  // そのものは破れないが、二重起動は孤児 in_flight の増減・summary の混乱・
  // 同じエンドポイントへの重複購入を生む。Vercel cron の重複発火は実在し得るし、
  // 手動トリガと定時が重なることもある（デモ日に一番困る形）。
  // TTL は maxDuration より少しだけ長く——短いと走行中に奪われ、長いと
  // 殺された後の再開が遅れる。
  const lease = await acquireLeaseFailClosed("l1-purchase", 330);
  if (!lease.acquired && lease.reason === "unverified") {
    return NextResponse.json({ ok: false, error: "lease_unverified" }, { status: 503 });
  }
  if (!lease.acquired) {
    return NextResponse.json(
      { ok: true, skipped: "already_running" },
      { status: 409 },
    );
  }

  try {
    const summary = await runL1Batch(laneMode === "own_chain" ? { onlyOwnChain: true } : {});
    return NextResponse.json({ ok: true, ...summary });
  } catch (error) {
    logServerErrorSafe("cron.l1-purchase", error);
    return NextResponse.json({ ok: false, error: "l1_failed" }, { status: 500 });
  } finally {
    await lease.release();
  }
}
const __disallowed = exportDisallowedMethodHandlers(["GET"]);
export const { POST, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);