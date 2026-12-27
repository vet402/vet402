import type homeStyles from "@/app/home.module.css";
import { getDb } from "@/lib/db/client";
import { handleFind } from "@/lib/find/find-handler";
import { readFindAlternatives } from "@/lib/find/reads";
import { FIND_MIN_DELIVERED_RATE, FIND_WINDOW_DAYS } from "@/lib/find/rank";
import { HOME_FIND_BUTTON } from "@/lib/og/home-copy";
import { SITE_URL } from "@/lib/site-url";

type HomeModule = typeof homeStyles;

type FindAlt = {
  url?: string;
  network?: string | null;
  price_usd?: number | null;
  delivered_rate_pct?: number | null;
  record_url?: string;
};

function oneQuery(q: string): string {
  return q.trim().slice(0, 80);
}

function httpsHref(url: string | undefined): string | null {
  if (!url || !url.startsWith("https://")) return null;
  return url;
}

async function loadFind(q: string): Promise<{ error: string | null; rows: FindAlt[] }> {
  const db = getDb();
  if (!db) {
    return { error: "no_ledger", rows: [] };
  }
  const res = await handleFind(new Request(`${SITE_URL}/api/v1/find?q=${encodeURIComponent(q)}`), {
    findAlternatives: (like, limit, ctx) =>
      readFindAlternatives(db, like, {
        limit,
        minDeliveredPct: Math.round(FIND_MIN_DELIVERED_RATE * 100),
        windowDays: FIND_WINDOW_DAYS,
        ...ctx,
      }),
  });
  const body = (await res.json()) as { error?: unknown; alternatives?: FindAlt[] };
  if (typeof body.error === "string") return { error: body.error, rows: [] };
  return { error: null, rows: Array.isArray(body.alternatives) ? body.alternatives : [] };
}

export async function FindDelivered({ q, s }: { q: string | null; s: HomeModule }) {
  const query = q ? oneQuery(q) : "";
  const result = query ? await loadFind(query) : null;
  return (
    <section id="lp-find" aria-labelledby="lp-find-title" className={s.section}>
      <h2 id="lp-find-title" className={s.h2}>
        {HOME_FIND_BUTTON}
      </h2>
      <p className={s.body}>
        One string of 3 to 80 characters goes to GET /api/v1/find as q. vet402 matches it to listing URLs and
        descriptions.
      </p>
      <form className={s.paste} method="get" action="/#lp-find">
        <label className={s.pasteLabel} htmlFor="lp-find-q">
          Words for the API
        </label>
        <div className={s.pasteRow}>
          <input
            id="lp-find-q"
            className={`${s.pasteInput} ${s.findField}`}
            name="q"
            minLength={3}
            maxLength={80}
            required
            defaultValue={query}
            placeholder="weather"
            autoComplete="off"
          />
          <button className={s.pasteGo} type="submit">
            {HOME_FIND_BUTTON}
          </button>
        </div>
      </form>
      {result?.error === "no_ledger" ? (
        <p className={s.body}>This server has no purchase ledger connected, so GET /api/v1/find did not run.</p>
      ) : null}
      {result && result.error && result.error !== "no_ledger" ? (
        <p className={s.body}>GET /api/v1/find returned {result.error}.</p>
      ) : null}
      {result && !result.error && result.rows.length === 0 ? (
        <p className={s.body}>No listing matched these words.</p>
      ) : null}
      {result && result.rows.length > 0 ? (
        <ul className={s.body}>
          {result.rows.map((row) => {
            const href = httpsHref(row.url);
            const record = httpsHref(row.record_url);
            return (
            <li key={href ?? record ?? row.url}>
              {href ? (
                <a className={s.inlineLink} href={href}>
                  {href}
                </a>
              ) : (
                row.url
              )}
              {row.network ? ` · ${row.network}` : ""}
              {typeof row.price_usd === "number" ? ` · ${row.price_usd} USD` : ""}
              {typeof row.delivered_rate_pct === "number" ? ` · ${row.delivered_rate_pct}% delivered` : ""}
              {record ? (
                <>
                  {" · "}
                  <a className={s.inlineLink} href={record}>
                    record
                  </a>
                </>
              ) : null}
            </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
}
