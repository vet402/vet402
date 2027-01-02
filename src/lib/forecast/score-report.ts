import { compareText } from "./compare.js";
import { civilPrevDay } from "./local-date.js";
import { parseForecast } from "../../../packages/sdk/dist/scored-buyer/forecast.js";
import { localDayWindow } from "../../../packages/sdk/dist/scored-buyer/local-day.js";
import { observeFromArchive } from "../../../packages/sdk/dist/scored-buyer/observe-archive.js";
import { pairedDays } from "../../../packages/sdk/dist/scored-buyer/paired.js";
import { stationPlace } from "../../../packages/sdk/dist/scored-buyer/places.js";
import { scoreForecast } from "../../../packages/sdk/dist/scored-buyer/score.js";
import type { AnswerResult, Forecast, PairedInput, ProofResult } from "../../../packages/sdk/dist/scored-buyer/types.js";
import { materializePicks } from "./build-picks.js";
import { dedupePurchaseRows } from "./dedupe-purchases.js";
import { proofFromReceiptAnchors } from "./receipt-proof.js";
import type { AnchorsMap, PurchaseRow, SkippedPurchase } from "./types.js";

const ROLE = "vet402-forecast";

type ShopDayKey = string;

function shopDayKey(shop: string, station: string, local_day: string): ShopDayKey {
  return `${shop}\t${station}\t${local_day}`;
}

type BuiltForecast = {
  forecast: Forecast;
  proof: ProofResult;
  answer: AnswerResult;
  unreadable: boolean;
  baseline: AnswerResult | null;
  local_day: string;
  shop_tx: Map<string, string | null>;
};

/** What was observed on one local day. `unreadable` is a saved file that cannot be read, and never the same as not saved yet. */
type DayAnswer = { answer: AnswerResult; unreadable: boolean };

async function observeLocalDay(observe: ReturnType<typeof observeFromArchive>, station: string, local_date: string): Promise<DayAnswer> {
  const place = stationPlace(station);
  const win = place === null ? null : localDayWindow(local_date, place.timeZone);
  if (win === null) return { answer: { status: "incomplete" }, unreadable: false };
  try {
    return { answer: await observe({ station, local_date, from_ms: win.start_ms, to_ms: win.end_ms }), unreadable: false };
  } catch {
    return { answer: { status: "incomplete" }, unreadable: true };
  }
}

async function buildForecasts(input: {
  picks: ReturnType<typeof materializePicks>["picks"];
  anchors: AnchorsMap;
  dir: string;
  now_ms: number;
  skipped: SkippedPurchase[];
}): Promise<BuiltForecast[]> {
  const observe = observeFromArchive({ folder: input.dir, nowMs: () => input.now_ms });
  const groups = new Map<string, typeof input.picks>();
  for (const p of input.picks) {
    const gk = `${p.station}\t${p.period_start_ms}\t${p.period_end_ms}\t${p.local_day}`;
    const list = groups.get(gk) ?? [];
    list.push(p);
    groups.set(gk, list);
  }
  const out: BuiltForecast[] = [];
  const keys = [...groups.keys()].sort();
  for (const gk of keys) {
    const list = groups.get(gk)!;
    list.sort((a, b) => compareText(a.shop, b.shop));
    const station = list[0]!.station;
    const local_day = list[0]!.local_day;
    const start_ms = list[0]!.period_start_ms;
    const end_ms = list[0]!.period_end_ms;
    const made_at_ms = list.reduce((m, p) => Math.max(m, p.attempted_at_ms), list[0]!.attempted_at_ms);
    const picks = list.map((p) => ({
      shop: p.shop,
      value_dc: p.value_dc,
      period_start_ms: p.period_start_ms,
      period_end_ms: p.period_end_ms,
      receipt_sha256: p.receipt_sha256,
    }));
    const question = { kind: "temp_max" as const, station, start_ms, end_ms };
    const raw = {
      v: 1,
      role: ROLE,
      question,
      picks,
      rule: "abs-error-1",
      answer_source: "nws-observations-1",
      made_at_ms,
    };
    const parsed = parseForecast(raw);
    if (!parsed.ok) {
      for (const p of list) input.skipped.push({ seller_request_id: p.seller_request_id, reason: "forecast_invalid" });
      continue;
    }
    const proof = proofFromReceiptAnchors({
      receipt_sha256s: picks.map((p) => p.receipt_sha256),
      anchors: input.anchors,
      start_ms,
    });
    const { answer, unreadable } = await observeLocalDay(observe, station, local_day);
    const prevDay = civilPrevDay(local_day);
    const baseline = prevDay === null ? null : (await observeLocalDay(observe, station, prevDay)).answer;
    const shop_tx = new Map<string, string | null>();
    for (const p of list) shop_tx.set(p.shop, p.tx_hash);
    out.push({ forecast: parsed.forecast, proof, answer, unreadable, baseline, local_day, shop_tx });
  }
  out.sort(
    (a, b) =>
      compareText(a.forecast.question.station, b.forecast.question.station) ||
      compareText(a.local_day, b.local_day) ||
      a.forecast.question.start_ms - b.forecast.question.start_ms,
  );
  return out;
}

function answerReason({ answer: a, unreadable }: DayAnswer): string {
  if (unreadable) return "answer_unreadable";
  if (a.status === "unscored") return `unscored:${a.reason}`;
  return a.status;
}

export type ScoreReport = {
  v: 1;
  shops: Array<{
    shop: string;
    forecast_days: number;
    scored_days: number;
    unscored_days: { total: number; by_reason: Record<string, number> };
    error_dc_sum: number;
    error_dc_count: number;
    baseline_error_dc_sum: number;
    baseline_error_dc_count: number;
  }>;
  station_days: Array<{
    station: string;
    local_day: string;
    proof: string;
    proof_tx_hashes: string[];
    picks: Array<{
      shop: string;
      value_dc: number;
      error_dc: number | null;
      purchase_tx_hash: string | null;
    }>;
    observed_value_dc: number | null;
    answer_status: string;
    answer_reason: string | null;
  }>;
  paired: Array<{
    shops: [string, string];
    days: Array<{ day: number; diff: number }>;
  }>;
  /** Ids with more than one row. The earliest paid row is the one scored. */
  duplicate_ids: string[];
  skipped: SkippedPurchase[];
};

export async function buildScoreReport(input: {
  purchases: readonly unknown[];
  anchors: AnchorsMap;
  dir: string;
  now_ms: number;
}): Promise<ScoreReport> {
  const { kept, dropped_duplicate_id, skipped: unreadable } = dedupePurchaseRows(input.purchases);
  const { picks, skipped } = materializePicks(kept);
  skipped.push(...unreadable);
  const built = await buildForecasts({ picks, anchors: input.anchors, dir: input.dir, now_ms: input.now_ms, skipped });

  const shopStats = new Map<
    string,
    {
      forecast_days: Set<ShopDayKey>;
      scored_days: Set<ShopDayKey>;
      unscored: Map<string, number>;
      error_dc_sum: number;
      error_dc_count: number;
      baseline_error_dc_sum: number;
      baseline_error_dc_count: number;
    }
  >();

  const station_days: ScoreReport["station_days"] = [];

  for (const row of built) {
    const scored = scoreForecast(row.forecast, row.answer, row.baseline);
    const proofLabel =
      row.proof.ok === true ? row.proof.kind : "proof_invalid";
    const proofTx: string[] = [];
    if (row.proof.ok === true && row.proof.kind !== "local_only") {
      for (const pick of row.forecast.picks) {
        const a = input.anchors[pick.receipt_sha256];
        if (a && typeof a.tx_hash === "string") proofTx.push(a.tx_hash);
      }
      proofTx.sort(compareText);
    }
    const pickRows = row.forecast.picks.map((pick) => {
      const err = scored.picks.find((p) => p.shop === pick.shop)?.error_dc ?? null;
      return {
        shop: pick.shop,
        value_dc: pick.value_dc,
        error_dc: err,
        purchase_tx_hash: row.shop_tx.get(pick.shop) ?? null,
      };
    });
    pickRows.sort((a, b) => compareText(a.shop, b.shop));

    let observed_value_dc: number | null = null;
    let answer_reason: string | null = null;
    if (row.unreadable) answer_reason = "answer_unreadable";
    else if (row.answer.status === "scored") observed_value_dc = row.answer.value_dc;
    else if (row.answer.status === "unscored") answer_reason = row.answer.reason;

    station_days.push({
      station: row.forecast.question.station,
      local_day: row.local_day,
      proof: proofLabel,
      proof_tx_hashes: proofTx,
      picks: pickRows,
      observed_value_dc,
      answer_status: row.unreadable ? "answer_unreadable" : row.answer.status,
      answer_reason,
    });

    const baselineCounted = new Set<ShopDayKey>();
    for (const pick of row.forecast.picks) {
      const shop = pick.shop;
      let st = shopStats.get(shop);
      if (!st) {
        st = {
          forecast_days: new Set(),
          scored_days: new Set(),
          unscored: new Map(),
          error_dc_sum: 0,
          error_dc_count: 0,
          baseline_error_dc_sum: 0,
          baseline_error_dc_count: 0,
        };
        shopStats.set(shop, st);
      }
      const dk = shopDayKey(shop, row.forecast.question.station, row.local_day);
      st.forecast_days.add(dk);
      const err = scored.picks.find((p) => p.shop === pick.shop)?.error_dc ?? null;
      if (err !== null) {
        st.scored_days.add(dk);
        st.error_dc_sum += err;
        st.error_dc_count += 1;
      } else {
        const reason = answerReason(row);
        st.unscored.set(reason, (st.unscored.get(reason) ?? 0) + 1);
      }
      if (scored.baseline_error_dc !== null && !baselineCounted.has(dk)) {
        baselineCounted.add(dk);
        st.baseline_error_dc_sum += scored.baseline_error_dc;
        st.baseline_error_dc_count += 1;
      }
    }
  }

  const shops = [...shopStats.keys()].sort(compareText).map((shop) => {
    const st = shopStats.get(shop)!;
    const by_reason: Record<string, number> = {};
    const reasons = [...st.unscored.keys()].sort();
    let unscoredTotal = 0;
    for (const r of reasons) {
      const n = st.unscored.get(r)!;
      by_reason[r] = n;
      unscoredTotal += n;
    }
    return {
      shop,
      forecast_days: st.forecast_days.size,
      scored_days: st.scored_days.size,
      unscored_days: { total: unscoredTotal, by_reason },
      error_dc_sum: st.error_dc_sum,
      error_dc_count: st.error_dc_count,
      baseline_error_dc_sum: st.baseline_error_dc_sum,
      baseline_error_dc_count: st.baseline_error_dc_count,
    };
  });

  const shopUrls = shops.map((s) => s.shop);
  const paired: ScoreReport["paired"] = [];
  for (let i = 0; i < shopUrls.length; i += 1) {
    for (let j = i + 1; j < shopUrls.length; j += 1) {
      const pair: [string, string] = [shopUrls[i]!, shopUrls[j]!];
      const forecasts: PairedInput[] = built.map((b) => ({
        forecast: b.forecast,
        proof: b.proof,
        answer: b.answer,
      }));
      const result = pairedDays({ shops: pair, stations: ["KSEA", "KORD", "KBOS"], forecasts });
      if (result.ok) {
        paired.push({ shops: [result.shops[0], result.shops[1]], days: result.days });
      }
    }
  }

  skipped.sort((a, b) => compareText(a.seller_request_id, b.seller_request_id) || compareText(a.reason, b.reason));

  return {
    v: 1,
    shops,
    station_days,
    paired,
    duplicate_ids: dropped_duplicate_id,
    skipped,
  };
}

export function localWindowForDay(station: string, local_day: string): { start_ms: number; end_ms: number } | null {
  const place = stationPlace(station);
  if (place === null) return null;
  return localDayWindow(local_day, place.timeZone);
}