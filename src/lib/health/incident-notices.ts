// ============================================================
// 障害の告知（2026-12-08 監査 F 可用性「障害の告知経路」）。
//
// 告知の経路は 1 つに決める: この一覧に 1 件足して main へ入れる（デプロイは push）。
// /status の「Incidents and recoveries」節がこの一覧を出す。外部の status サービスは使わない
// （新しい契約をしない）。手順と「いつ告知するか」の線は docs/INCIDENT_RUNBOOK.md の
// 「障害の告知」節が正典。
//
// /status の 30 日の行（health_snapshots）は機械が書く記録で、ここは人が書く説明である。
// 行は「いつ赤かったか」を言い、告知は「何が使えなかったか・直ったか・何をすればよいか」を言う。
// 短い赤（5 分未満の error・30 分未満の degraded）は行だけに残し、告知しない。
// ============================================================

export type IncidentState = "investigating" | "identified" | "monitoring" | "resolved";

export interface IncidentUpdate {
  /** ISO 8601 UTC（例 2026-12-08T22:05:00Z）。 */
  at: string;
  state: IncidentState;
  /** 英語・主語は vet402。「we」は使わない（公開面の声）。 */
  text: string;
}

export interface IncidentNotice {
  /** 一意な短い id（例 2026-12-08-scoring-timeouts）。 */
  id: string;
  title: string;
  /** 影響を受けた面（例 "GET /api/v1/resources/{id}/decision"）。 */
  affected: string[];
  /** 障害の始まり（ISO 8601 UTC）。 */
  startedAt: string;
  /** 復旧の時刻。未復旧は null。 */
  resolvedAt: string | null;
  /** 古い順。最後の 1 件が今の状態。 */
  updates: IncidentUpdate[];
}

/**
 * 告知の一覧。新しいものを先頭に足す。
 * 2026-12-08 時点で告知に当たる障害は無い（直近 30 日の error は 11/24・12/06 の 1 分未満のみ）。
 */
export const INCIDENT_NOTICES: readonly IncidentNotice[] = [];

/** この一覧を始めた日。頁は「ここに載せ始めてから」と言い、それより前を「障害なし」と言わない。 */
export const INCIDENT_NOTICES_SINCE = "2026-12-08";

/** /status に出す期間。これより前に復旧した告知は出さない（未復旧は期間に関係なく出す）。 */
export const INCIDENT_NOTICE_WINDOW_DAYS = 90;

const STATES: ReadonlySet<string> = new Set(["investigating", "identified", "monitoring", "resolved"]);

function isIsoUtc(s: string): boolean {
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?Z$/.test(s) && !Number.isNaN(Date.parse(s));
}

/** 一覧の形の誤りを返す（空なら正しい）。試験が全件に掛ける。 */
export function incidentNoticeProblems(notices: readonly IncidentNotice[]): string[] {
  const problems: string[] = [];
  const ids = new Set<string>();
  for (const n of notices) {
    const where = n.id || "(no id)";
    if (!n.id) problems.push(`${where}: id is empty`);
    if (ids.has(n.id)) problems.push(`${where}: duplicate id`);
    ids.add(n.id);
    if (!n.title.trim()) problems.push(`${where}: title is empty`);
    if (!isIsoUtc(n.startedAt)) problems.push(`${where}: startedAt is not ISO UTC`);
    if (n.resolvedAt !== null && !isIsoUtc(n.resolvedAt)) problems.push(`${where}: resolvedAt is not ISO UTC`);
    if (n.resolvedAt !== null && Date.parse(n.resolvedAt) < Date.parse(n.startedAt)) {
      problems.push(`${where}: resolvedAt is before startedAt`);
    }
    if (n.updates.length === 0) problems.push(`${where}: no updates`);
    let prev = -Infinity;
    for (const u of n.updates) {
      if (!isIsoUtc(u.at)) problems.push(`${where}: update time ${u.at} is not ISO UTC`);
      if (!STATES.has(u.state)) problems.push(`${where}: unknown state ${u.state}`);
      if (!u.text.trim()) problems.push(`${where}: empty update text`);
      if (/\bwe\b/i.test(u.text) || /\bwe\b/i.test(n.title)) problems.push(`${where}: public voice is first person plural`);
      const t = Date.parse(u.at);
      if (t < prev) problems.push(`${where}: updates are not oldest first`);
      prev = t;
    }
    const last = n.updates[n.updates.length - 1];
    if (last && (last.state === "resolved") !== (n.resolvedAt !== null)) {
      problems.push(`${where}: resolvedAt and the last update's state disagree`);
    }
  }
  return problems;
}

/** /status に出す告知: 未復旧すべてと、期間内に復旧したもの。始まりの新しい順。 */
export function incidentNoticesForStatusPage(
  now: Date,
  notices: readonly IncidentNotice[] = INCIDENT_NOTICES,
): IncidentNotice[] {
  const cutoff = now.getTime() - INCIDENT_NOTICE_WINDOW_DAYS * 24 * 60 * 60 * 1000;
  return notices
    .filter((n) => n.resolvedAt === null || Date.parse(n.resolvedAt) >= cutoff)
    .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));
}
