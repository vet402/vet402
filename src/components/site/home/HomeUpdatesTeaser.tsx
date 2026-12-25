import Link from "next/link";
import { latestSiteUpdates } from "@/lib/site/updates";

type Styles = Record<string, string>;

export function HomeUpdatesTeaser({ s }: { s: Styles }) {
  const rows = latestSiteUpdates(3);
  return (
    <aside className={s.capTeaser} aria-labelledby="lp-updates-teaser">
      <p id="lp-updates-teaser" className={s.readAt}>
        What&apos;s new
      </p>
      <ul>
        {rows.map((row) => (
          <li key={`${row.date}-${row.title}`}>
            <time dateTime={row.date}>{row.date}</time>
            {" · "}
            <Link href={row.href}>{row.title}</Link>
          </li>
        ))}
      </ul>
      <Link href="/updates" className={s.capTeaserAll}>
        More updates
      </Link>
    </aside>
  );
}