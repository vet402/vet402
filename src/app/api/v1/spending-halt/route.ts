import { NextRequest, NextResponse } from "next/server";
import { getClientIp } from "@/lib/api/client-ip";
import { consumeIpRateLimit, ipRateLimitHeaders } from "@/lib/api/ip-rate-limit";
import { isSpendingHalted } from "@/lib/observatory/kill-switch";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";

/**
 * GET /api/v1/spending-halt — 自社の見張り向けの 1 ビットの口（2026-12-14）。
 *
 * 管理リポの購入停止の見張りが「いま vet402 が支出を止めているか」を遅れなく読むための口。
 * 同じ 1 ビットは /api/v1/observatory/state（spendingHalted）でも公開しているが、あちらは
 * CDN に最大 15 分（＋SWR 30 分）残るので、止めた直後を読めない。/api/health の公開本文は
 * {status} だけ（2026-08-06 監査の決定）なので、そこへは足さない。
 *
 * - 本文は {spending_halted, as_of} だけ。reason・source は出さない（理由の文は運用者の自由記述）。
 * - 値は isSpendingHalted()。毎回 DB を読み、読めなければ true（止めている側）に倒れる。
 * - 鍵なしの日の枠（keyless_daily_usage）には数えない。IP ごとの分の制限は /api/health と同じ 60/分。
 * - Cache-Control: no-store。CDN にも途中にも残さない。
 */

const SPENDING_HALT_RATE_LIMIT = 60;
const SPENDING_HALT_RATE_WINDOW_MS = 60_000;

const NO_STORE = "no-store";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const ip = getClientIp(request) ?? "unknown";
  const limited = await consumeIpRateLimit(
    `spending-halt:${ip}`,
    SPENDING_HALT_RATE_LIMIT,
    SPENDING_HALT_RATE_WINDOW_MS,
  );
  const headers = { ...ipRateLimitHeaders(limited), "Cache-Control": NO_STORE };
  if (limited.unavailable) {
    // 枠ストアに届かない＝DB に届かない。停止の値も読めないので、値を書かずに 503。
    return NextResponse.json({ error: "temporarily_unavailable" }, { status: 503, headers });
  }
  if (!limited.allowed) {
    // 絞った呼び手には絞ったことだけを返す。停止の値は載せない。
    return NextResponse.json({ error: "rate_limited" }, { status: 429, headers });
  }

  const verdict = await isSpendingHalted();
  return NextResponse.json(
    { spending_halted: verdict.halted, as_of: new Date().toISOString() },
    { status: 200, headers },
  );
}

const __disallowed = exportDisallowedMethodHandlers(["GET"]);
export const { POST, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);
