// ============================================================
// 2026-12-08 監査 F 可用性（−3「障害の告知経路」）。
// 経路は src/lib/health/incident-notices.ts の一覧 → /status の section 2。手順は docs/INCIDENT_RUNBOOK.md。
// ここで固定するのは: 一覧の形が正しい・未復旧は期間に関係なく出る・古い復旧は落ちる・
// 頁と runbook がこの経路を指している。
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  INCIDENT_NOTICES,
  INCIDENT_NOTICE_WINDOW_DAYS,
  incidentNoticeProblems,
  incidentNoticesForStatusPage,
  type IncidentNotice,
} from "@/lib/health/incident-notices";

const read = (rel: string) => readFileSync(rel, "utf8");

function notice(over: Partial<IncidentNotice>): IncidentNotice {
  return {
    id: "x",
    title: "Decision API timeouts",
    affected: ["GET /api/v1/resources/{id}/decision"],
    startedAt: "2026-12-01T10:00:00Z",
    resolvedAt: "2026-12-01T11:00:00Z",
    updates: [
      { at: "2026-12-01T10:05:00Z", state: "investigating", text: "vet402 is looking into slow decisions." },
      { at: "2026-12-01T11:00:00Z", state: "resolved", text: "Decisions answer normally again." },
    ],
    ...over,
  };
}

test("掲載中の告知はすべて形が正しい", () => {
  assert.deepEqual(incidentNoticeProblems(INCIDENT_NOTICES), []);
});

test("形の誤りを拾う: 復旧時刻と最後の状態の食い違い・一人称複数・時刻の順・id の重複", () => {
  const outOfOrder = notice({
    id: "order",
    updates: [
      { at: "2026-12-01T11:00:00Z", state: "investigating", text: "Looking." },
      { at: "2026-12-01T10:00:00Z", state: "resolved", text: "Back." },
    ],
  });
  const voice = notice({
    id: "voice",
    updates: [{ at: "2026-12-01T11:00:00Z", state: "resolved", text: "We fixed it." }],
  });
  const mismatch = notice({
    id: "mismatch",
    resolvedAt: null,
    updates: [{ at: "2026-12-01T11:00:00Z", state: "resolved", text: "Back." }],
  });
  const problems = incidentNoticeProblems([outOfOrder, voice, mismatch, notice({ id: "mismatch" })]).join("\n");
  assert.match(problems, /order: updates are not oldest first/);
  assert.match(problems, /voice: public voice is first person plural/);
  assert.match(problems, /mismatch: resolvedAt and the last update's state disagree/);
  assert.match(problems, /mismatch: duplicate id/);
});

test("未復旧は期間に関係なく出し、期間より前に復旧した告知は落とす。新しい順", () => {
  const now = new Date("2026-12-08T00:00:00Z");
  const old = notice({ id: "old", startedAt: "2026-08-01T00:00:00Z", resolvedAt: "2026-08-01T01:00:00Z" });
  const open = notice({
    id: "open",
    startedAt: "2026-07-01T00:00:00Z",
    resolvedAt: null,
    updates: [{ at: "2026-07-01T00:05:00Z", state: "monitoring", text: "Watching." }],
  });
  const recent = notice({ id: "recent" });
  const shown = incidentNoticesForStatusPage(now, [old, open, recent]).map((n) => n.id);
  assert.deepEqual(shown, ["recent", "open"]);
  assert.equal(INCIDENT_NOTICE_WINDOW_DAYS, 90);
});

test("/status が告知の節を出し、runbook が告知の手順でこの一覧を指す", () => {
  const page = read("src/app/status/page.tsx");
  assert.match(page, /<StatusIncidentNotices now=\{renderedAt\} \/>/);
  assert.match(page, /Incidents and recoveries/);
  const runbook = read("docs/INCIDENT_RUNBOOK.md");
  assert.match(runbook, /src\/lib\/health\/incident-notices\.ts/);
});
