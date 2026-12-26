import { NextRequest, NextResponse } from "next/server";
import { getClientIp } from "@/lib/api/client-ip";
import { consumeIpRateLimit, ipRateLimitHeaders } from "@/lib/api/ip-rate-limit";
import { endpointHasL0Probe, endpointL0OfferBadge } from "@/lib/badge/l0-offer-badge";
import { endpointReceiptBadge, renderReceiptBadgeSvg } from "@/lib/badge/receipt-badge";
import { unreadReceiptBadgeResponse } from "@/lib/badge/unread-badge-response";
import { getEndpointL0BadgeSummary, getEndpointPurchases } from "@/lib/observatory/reader";
import { publicProbeWord } from "@/lib/observatory/l0-verdict";
import { getDb } from "@/lib/db/client";
import { readRecordSides } from "@/lib/sellers/reader";
import { scheduleBadgeFetch } from "@/lib/badge/fetch-stats";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { UUID_RE } from "@/lib/validation/uuid";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";

/**
 * Embeddable SVG receipt badge for one x402 endpoint (seller-outreach hook,
 * 2026-08-18). A seller vet402 has actually paid can paste this on their own
 * site: "vet402: 3/5 settled". Facts only — no trust judgment, no green/red
 * (that is the trust badge's job; this one states a measurement). Key-less,
 * IP-rate-limited, CDN-cached like the other badge routes — the 10-minute CDN
 * window is the hand-written Cache-Control (s-maxage=600) in svgResponse.
 * 2026-09-04 監査 D・P2: force-dynamic の下で効かない `revalidate = 600` を消した。
 */

// 2026-12-16 特命の決定: 一覧に載るバッジは鍵なし・回数の上限なしで無料。CDN（s-maxage=600）が大半を返すので、
// 元に届く分だけを IP ごとに毎分 600 で止める（乱用の歯止めで、値段の枠ではない。1 頁に出品が数百並ぶ一覧を通す）。
const BADGE_LIMIT = 600;
const BADGE_WINDOW_MS = 60_000;

/**
 * バッジに焼き込む主体。ホスト名が読めればホスト名、読めなければ endpoint ID の先頭。
 * **空にしない**——第二行が空だと、落とした SVG が誰の数字か名乗らないまま通用する。
 */
function badgeSubject(resourceUrl: string | null, endpointId: string): string {
  if (resourceUrl) {
    try {
      return new URL(resourceUrl).host;
    } catch {
      // 落ちない。ID へ退く。
    }
  }
  return endpointId.slice(0, 8);
}

/** 最後に測った日（UTC の YYYY-MM-DD）。1 件も無ければ null。 */
function lastMeasuredOn(purchases: { attemptedAt: Date | null }[]): string | null {
  for (const p of purchases) {
    if (p.attemptedAt) return p.attemptedAt.toISOString().slice(0, 10);
  }
  return null;
}

function svgResponse(svg: string, cache: string): NextResponse {
  return new NextResponse(svg, {
    headers: {
      "content-type": "image/svg+xml; charset=utf-8",
      "cache-control": cache,
    },
  });
}

// 2026-09-02 監査: 静的化された route handler が prerender から古い判定を返すのを防ぐ（09c1fa0 と同じ欠陥）。
export const dynamic = "force-dynamic";

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const ip = getClientIp(request) ?? "unknown";
  const limited = await consumeIpRateLimit(`badge-endpoint:${ip}`, BADGE_LIMIT, BADGE_WINDOW_MS);
  // The shared store did not answer: this is vet402's outage. The embed says so in place of a broken image.
  if (limited.unavailable) return unreadReceiptBadgeResponse();
  if (!limited.allowed) {
    return NextResponse.json(
      { error: "rate_limited" },
      { status: 429, headers: ipRateLimitHeaders(limited) },
    );
  }

  const { id } = await params;
  const clean = id.replace(/\.svg$/, "");
  if (!UUID_RE.test(clean)) {
    return NextResponse.json({ error: "invalid_endpoint_id" }, { status: 400 });
  }

  try {
    const record = await getEndpointPurchases(clean);
    if (!record) {
      // Unknown endpoint: render the honest "not yet measured" badge rather
      // than a 404 image, so a stale embed degrades to a truthful state.
      const badge = endpointReceiptBadge({ attemptCount: 0, settledCount: 0 });
      scheduleBadgeFetch(request.headers.get("referer"), "endpoint");
      return svgResponse(renderReceiptBadgeSvg(badge), "public, max-age=60");
    }
    const subject = badgeSubject(record.resourceUrl, record.endpointId);
    if (record.attemptCount === 0) {
      const l0 = await getEndpointL0BadgeSummary(clean);
      if (l0 && endpointHasL0Probe(l0.probeVerdictsNewestFirst)) {
        const measuredOn = l0.lastProbedAt ? l0.lastProbedAt.toISOString().slice(0, 10) : null;
        const badge = endpointL0OfferBadge({
          publishedWord: publicProbeWord(l0.catalogStatus, l0.probeVerdictsNewestFirst),
          subject,
          measuredOn,
        });
        scheduleBadgeFetch(request.headers.get("referer"), "endpoint");
        return svgResponse(
          renderReceiptBadgeSvg(badge),
          "public, s-maxage=600, stale-while-revalidate=1200",
        );
      }
      const badge = endpointReceiptBadge({ attemptCount: 0, settledCount: 0, subject, measuredOn: null });
      scheduleBadgeFetch(request.headers.get("referer"), "endpoint");
      return svgResponse(renderReceiptBadgeSvg(badge), "public, max-age=60");
    }
    // 2026-09-29 第4巡: vet402 の側の失敗を分母から外す（記録頁と同じ分類・src/lib/sellers）。
    // 2026-12-26: 読めない時は外せないまま売り手の失敗として配らず、下の catch で「今は読めない」の印にする。
    const db = getDb();
    const sides = db ? await readRecordSides(db, clean) : null;
    const badge = endpointReceiptBadge({
      vet402Side: sides
        ? { count: sides.vet402Side, settled: sides.vet402SideSettled, held: sides.vet402SideHeld, heldSettled: sides.vet402SideHeldSettled }
        : undefined,
      attemptCount: record.attemptCount,
      settledCount: record.settledCount,
      // 2026-09-04 監査 E・P0-3: settled だけを描くと「金は動いたが品は来ていない」
      // endpoint が満点のバッジを配れる。
      deliveredCount: record.deliveredCount,
      // 2026-09-05: 支払い後 4xx は判定保留。実名の売り手に対して
      // 「10/10 settled · 0 delivered」を配っていたのを止める。
      inconclusiveCount: record.inconclusiveCount,
      // 2026-09-17 Issue #29: 保留は settled の外にもある。delivered の上限に使うのは settled の分だけ。
      inconclusiveSettledCount: record.inconclusiveSettledCount,
      // 2026-09-05: 誰の・いつの数字かをバッジ自身に焼き込む（落として固定できないように）。
      subject,
      measuredOn: lastMeasuredOn(record.purchases),
    });
    scheduleBadgeFetch(request.headers.get("referer"), "endpoint");
    return svgResponse(
      renderReceiptBadgeSvg(badge),
      "public, s-maxage=600, stale-while-revalidate=1200",
    );
  } catch (error) {
    logServerErrorSafe("badge_endpoint", error);
    scheduleBadgeFetch(request.headers.get("referer"), "endpoint");
    return unreadReceiptBadgeResponse();
  }
}
const __disallowed = exportDisallowedMethodHandlers(["GET"]);
export const { POST, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);
