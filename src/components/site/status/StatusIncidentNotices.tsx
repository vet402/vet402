import {
  INCIDENT_NOTICE_WINDOW_DAYS,
  INCIDENT_NOTICES_SINCE,
  incidentNoticesForStatusPage,
  type IncidentNotice,
} from "@/lib/health/incident-notices";

function fmt(iso: string): string {
  return iso.slice(0, 16).replace("T", " ") + " UTC";
}

function Notice({ notice }: { notice: IncidentNotice }) {
  const last = notice.updates[notice.updates.length - 1];
  return (
    <li className="space-y-1">
      <p className="text-brand">
        <strong>{notice.title}</strong>{" "}
        <span className={notice.resolvedAt ? "text-brand-lift" : "text-warn-ink"}>
          {notice.resolvedAt ? `resolved ${fmt(notice.resolvedAt)}` : last?.state ?? "investigating"}
        </span>
      </p>
      <p className="text-brand-lift">
        Started {fmt(notice.startedAt)}. Affected: {notice.affected.join(", ")}.
      </p>
      <ol className="list-none space-y-1 pl-0">
        {[...notice.updates].reverse().map((u) => (
          <li key={u.at + u.state}>
            <span className="text-brand-lift">{fmt(u.at)}</span> <strong>{u.state}</strong>. {u.text}
          </li>
        ))}
      </ol>
    </li>
  );
}

/** /status section 2. Human-written notices from src/lib/health/incident-notices.ts (runbook: docs/INCIDENT_RUNBOOK.md). */
export function StatusIncidentNotices({ now }: { now: Date }) {
  const notices = incidentNoticesForStatusPage(now);
  if (notices.length === 0) {
    return (
      <p className="doc-p">
        No open incident, and none resolved in the last {INCIDENT_NOTICE_WINDOW_DAYS} days among the notices
        posted here since {INCIDENT_NOTICES_SINCE}. Short red samples (an error under five minutes, a degraded
        spell under thirty) are not posted as notices; they stay in section 4 below.
      </p>
    );
  }
  return (
    <ul className="list-none space-y-4 pl-0 text-[0.84375rem]">
      {notices.map((n) => (
        <Notice key={n.id} notice={n} />
      ))}
    </ul>
  );
}
