// ============================================================
// 公開 corrections / disputes API 応答の集計（純粋関数・DB なし）。
// ============================================================
import type { CorrectionLevel, CorrectionRow } from "@/lib/observatory/corrections";

export type CorrectionsApiPage = {
  corrections: CorrectionRow[];
  page?: { nextCursor?: string | null };
};

export type MonthKey = string;

export type CorrectionsByMonth = {
  total: number;
  byLevel: Record<CorrectionLevel, number>;
};

export function monthKeyFromTimestamp(createdAt: string): MonthKey | null {
  const m = /^(\d{4}-\d{2})/.exec(createdAt.trim());
  return m ? m[1]! : null;
}

export function aggregateCorrections(rows: readonly CorrectionRow[]): Record<MonthKey, CorrectionsByMonth> {
  const levels: CorrectionLevel[] = ["l0", "l1", "l2", "listing"];
  const emptyLevel = (): Record<CorrectionLevel, number> => ({
    l0: 0,
    l1: 0,
    l2: 0,
    listing: 0,
  });
  const out: Record<MonthKey, CorrectionsByMonth> = {};
  for (const row of rows) {
    const month = monthKeyFromTimestamp(row.created_at);
    if (!month) continue;
    const level = row.level as CorrectionLevel;
    if (!levels.includes(level)) continue;
    const bucket = out[month] ?? { total: 0, byLevel: emptyLevel() };
    bucket.total++;
    bucket.byLevel[level]++;
    out[month] = bucket;
  }
  return out;
}

export type PublicDisputeRow = {
  id: string;
  created_at: string;
  status: string;
  closed_at?: string | null;
  remeasured_at?: string | null;
  updated_at?: string | null;
};

export type DisputesApiPage = {
  disputes?: PublicDisputeRow[];
  page?: { nextCursor?: string | null };
};

export const DISPUTES_PROCESSING_UNAVAILABLE_NOTE =
  "Public GET /api/v1/observatory/disputes does not list measurement disputes with open and close timestamps " +
  "(trade-scoped GET only). Processing days from opened to remeasured/closed cannot be reproduced from that response.";

export type DisputeProcessingDays = {
  available: false;
  note: string;
} | {
  available: true;
  count: number;
  medianDays: number | null;
  p95Days: number | null;
};

export type DisputesByMonth = {
  count: number;
};

export type DisputesAggregate = {
  byMonth: Record<MonthKey, DisputesByMonth> | null;
  processingDays: DisputeProcessingDays;
  note: string | null;
};

function closedInstant(row: PublicDisputeRow): number | null {
  const raw = row.remeasured_at ?? row.closed_at ?? (row.status === "remeasured" || row.status === "closed" ? row.updated_at : null);
  if (!raw) return null;
  const t = Date.parse(raw);
  return Number.isFinite(t) ? t : null;
}

export function aggregateDisputesFromPublicApi(body: unknown): DisputesAggregate {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return {
      byMonth: null,
      processingDays: { available: false, note: DISPUTES_PROCESSING_UNAVAILABLE_NOTE },
      note: DISPUTES_PROCESSING_UNAVAILABLE_NOTE,
    };
  }
  const disputes = (body as DisputesApiPage).disputes;
  if (!Array.isArray(disputes)) {
    return {
      byMonth: null,
      processingDays: { available: false, note: DISPUTES_PROCESSING_UNAVAILABLE_NOTE },
      note: DISPUTES_PROCESSING_UNAVAILABLE_NOTE,
    };
  }

  const byMonth: Record<MonthKey, DisputesByMonth> = {};
  const durations: number[] = [];

  for (const row of disputes) {
    if (!row || typeof row !== "object") continue;
    const created = typeof row.created_at === "string" ? row.created_at : "";
    const month = monthKeyFromTimestamp(created);
    if (!month) continue;
    byMonth[month] = { count: (byMonth[month]?.count ?? 0) + 1 };

    const opened = Date.parse(created);
    const closed = closedInstant(row as PublicDisputeRow);
    if (Number.isFinite(opened) && closed !== null) {
      durations.push(Math.max(0, (closed - opened) / 86_400_000));
    }
  }

  if (durations.length === 0) {
    return {
      byMonth,
      processingDays: {
        available: false,
        note:
          "Dispute list rows lack remeasured_at/closed_at (or equivalent) in the public response; processing days are not published.",
      },
      note: null,
    };
  }

  durations.sort((a, b) => a - b);
  const medianDays = durations[Math.floor(durations.length / 2)] ?? null;
  const p95Days = durations[Math.min(durations.length - 1, Math.ceil(durations.length * 0.95) - 1)] ?? null;

  return {
    byMonth,
    processingDays: { available: true, count: durations.length, medianDays, p95Days },
    note: null,
  };
}