import { NextRequest, NextResponse } from "next/server";
import { authorizeCron } from "@/lib/cron/auth";
import { acquireLeaseFailClosed } from "@/lib/cron/lease-fail-closed";
import { createSolanaLateReadCache, makeChainNonceReader, makeChainTransferReader, recoverLateSettlements } from "@/lib/settlements/recover-late";
import { readAuthorizationNonces, readAuthorizationState } from "@/lib/observatory/settlement-verify";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";

// 遅延回収のチェーン直読み——Tempo・Arc・Solana・Stellar・Avalanche のレーン（2026-11-03・数字の監査 結論 #1 型 (a); Stellar は 2026-11-26）。
//
// なぜ index-settlements と分けるか: あちらは索引の段（EVM 120 + Solana 60 + XRPL 20 秒）と Base の直読み（45 秒）の後ろに
// Celo / BNB / Arbitrum / Avalanche の直読みを並べていて、締切（285 秒）までの残りで頭打ちになる。そこへこれらを足すと、
// 索引が長引いた日は一度も読まれない。ここは自分の 300 秒を持ち、5 本のレーンに 30 秒ずつ（締切で頭打ち）を配る。
// 索引の段（SQL だけ・索引に載った着金を貼る）と売り手の名指した tx の昇格も走るが、どちらも冪等で、同じ日に 2 回走っても
// 貼る行は 1 回しか貼れない（部分一意 index・RECOVERABLE_ROW の読み直し）。
//
// 時刻（vercel.json）: index-settlements（13:00 UTC）の後・verify-settlements（14:00 UTC）の前。貼った行は settle_claimed で、
// 照合器が同じ日に settled にする。Solana は memo が一致した行だけ、同じ実行で verifySolanaSettlement が通れば settled にする
// （通らなければ settle_claimed のまま、14:00 の照合器に残す）。
// 読み手: TEMPO_RPC_URL・ARC_RPC_URL・SOLANA_RPC_URL が無いレーンは何も読まない（行を変えない）。
// Stellar は Horizon（既定 https://horizon.stellar.org。STELLAR_HORIZON_URL があればそちら）を読む。
export const maxDuration = 300;

/** この cron が走らせるレーン。index-settlements の lanes と重ねない。 */
// 2026-12-04: Avalanche を index-settlements から移した。あちらの最後の段で締切までに順番が来ず、一度も読んでいなかった
// （本番で読んだ行 0・未読 38）。AVALANCHE_RPC_URL が無ければ読まない（行を変えない）のは同じ。
const RECOVER_LATE_CHAINS_LANES = ["tempo", "arc", "solana", "stellar", "avalanche"] as const;

export async function GET(request: NextRequest) {
  if (!authorizeCron(request)) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }
  const lease = await acquireLeaseFailClosed("recover-late-chains", 330);
  if (!lease.acquired && lease.reason === "unverified") {
    return NextResponse.json({ ok: false, error: "lease_unverified" }, { status: 503 });
  }
  if (!lease.acquired) {
    return NextResponse.json({ ok: true, skipped: "lease_held" });
  }
  const deadlineAt = Date.now() + (maxDuration - 15) * 1000;
  try {
    // Solana の署名一覧と取引は、この 1 回の実行の中で両方の読み手が使い回す。
    const solanaCache = createSolanaLateReadCache();
    const lateSettlements = await recoverLateSettlements({
      readNonces: makeChainNonceReader({ evm: readAuthorizationNonces, solanaCache }),
      readTransfers: makeChainTransferReader({ solanaCache }),
      readAuthorizationState,
      chainReadLimit: 20,
      deadlineAt,
      lanes: [...RECOVER_LATE_CHAINS_LANES],
    });
    return NextResponse.json({ ok: true, lanes: RECOVER_LATE_CHAINS_LANES, lateSettlements });
  } catch (error) {
    logServerErrorSafe("cron.recover-late-chains", error);
    return NextResponse.json({ ok: false, error: "recover_failed" }, { status: 500 });
  } finally {
    await lease.release();
  }
}
const __disallowed = exportDisallowedMethodHandlers(["GET"]);
export const { POST, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);
