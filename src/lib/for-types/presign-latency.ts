// /for/wallets に出す presign の速さ（2026-11-29）。数字は public/data/presign-latency.json だけから読む。
// 頁に数字を固定で書かない。プローブが JSON を書き換えて commit すれば、次のデプロイで頁も変わる。
// tests/for-wallets-latency.test.ts が、頁の行と JSON の値が同じであることを確かめる。
import latencyJson from "../../../public/data/presign-latency.json";

export const PRESIGN_LATENCY_PATH = "/data/presign-latency.json";

type Pcts = { p50?: number | null; p90?: number | null; p95?: number | null; p99?: number | null; max?: number | null };

export type PresignLatencyDoc = {
  measured_at?: string;
  warmup_samples?: number;
  server_ms?: Pcts;
  distinct_sellers?: {
    measured_at?: string;
    requests?: number;
    samples?: number;
    non_200?: number;
    skipped_not_402?: number;
    skipped_fetch_error?: number;
    server_ms?: Pcts;
    wall_ms?: Pcts;
    decide_samples?: number;
    decide_ms?: Pcts;
    /** 判定の段（db_decide）の p95 の目標。プローブが JSON に書く。測った値と並べて出すだけで、約束ではない。 */
    target_p95_decide_ms?: number;
  };
};

export type LatencyRow = { label: string; n: number; p50: string; p90: string; p95: string; p99: string; max: string };

export type PresignLatencyFacts = {
  measuredAt: string;
  requests: number;
  samples: number;
  non200: number;
  skippedNot402: number;
  skippedNoAnswer: number;
  rows: LatencyRow[];
  decideP95: number | null;
  decideTargetMs: number | null;
  decideUnderTarget: boolean | null;
  sameSeller: { measuredAt: string; n: number; p50: string; p95: string; p99: string } | null;
};

function ms(v: number | null | undefined): string {
  return typeof v === "number" ? `${v.toFixed(1)} ms` : "not measured";
}

function row(label: string, n: number, p: Pcts | undefined): LatencyRow {
  return { label, n, p50: ms(p?.p50), p90: ms(p?.p90), p95: ms(p?.p95), p99: ms(p?.p99), max: ms(p?.max) };
}

/** "2026-11-29T12:33:53.019Z" → "2026-11-29 12:33 UTC"。読めなければそのまま。 */
export function utcMinute(iso: string | undefined): string {
  if (!iso) return "unknown time";
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(iso);
  return m ? `${m[1]} ${m[2]} UTC` : iso;
}

/** JSON から頁の行を作る。初めて確かめる売り手の系列が無い、または p95 が無い JSON では null（頁は節を出さない）。 */
export function presignLatencyFacts(doc: PresignLatencyDoc): PresignLatencyFacts | null {
  const d = doc.distinct_sellers;
  if (!d || typeof d.samples !== "number" || d.samples < 1 || typeof d.server_ms?.p95 !== "number") return null;
  const decideN = typeof d.decide_samples === "number" ? d.decide_samples : 0;
  const decideP95 = decideN > 0 && typeof d.decide_ms?.p95 === "number" ? d.decide_ms.p95 : null;
  const rows = [row("Server time, whole check", d.samples, d.server_ms)];
  if (decideN > 0) rows.push(row("Decision step inside it", decideN, d.decide_ms));
  rows.push(row("Round trip from the probe, network included", d.samples, d.wall_ms));
  const same = doc.server_ms;
  const target = typeof d.target_p95_decide_ms === "number" ? d.target_p95_decide_ms : null;
  return {
    measuredAt: utcMinute(d.measured_at),
    requests: d.requests ?? d.samples,
    samples: d.samples,
    non200: d.non_200 ?? 0,
    skippedNot402: d.skipped_not_402 ?? 0,
    skippedNoAnswer: d.skipped_fetch_error ?? 0,
    rows,
    decideP95,
    decideTargetMs: target,
    decideUnderTarget: decideP95 === null || target === null ? null : decideP95 < target,
    sameSeller:
      same && typeof doc.warmup_samples === "number" && doc.warmup_samples > 0 && typeof same.p50 === "number"
        ? { measuredAt: utcMinute(doc.measured_at), n: doc.warmup_samples, p50: ms(same.p50), p95: ms(same.p95), p99: ms(same.p99) }
        : null,
  };
}

export const PRESIGN_LATENCY_FACTS = presignLatencyFacts(latencyJson as PresignLatencyDoc);
