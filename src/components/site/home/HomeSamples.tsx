"use client";

import type { HomeVerdictSampleRow } from "@/lib/observatory/home-verdict-samples";
import { verdictWhy } from "@/lib/home/verdict-why";
import { askWorkbench } from "@/lib/home/lp-events";
import { SplitUrl } from "@/components/site/home/SplitUrl";

const VERDICTS = ["ALLOW", "WARN", "BLOCK"] as const;

/** One live record for each verdict. A row loads its seller into the workbench, which asks the API again. */
export function HomeSamples({ rows, s }: { rows: HomeVerdictSampleRow[]; s: Record<string, string> }) {
  return (
    <div className={s.samples}>
      {VERDICTS.map((v) => {
        const row = rows.find((r) => r.recommendation === v);
        const pill = <span className={`${s.pill} ${s[v === "ALLOW" ? "tAllow" : v === "WARN" ? "tWarn" : "tBlock"]}`}>{v}</span>;
        if (!row) {
          return (
            <div key={v} className={s.sampleRow}>
              {pill}
              <span className={s.sampleNone}>No public example to show right now.</span>
            </div>
          );
        }
        // The home page never names a seller it stops on. The record behind the row does, with its reasons.
        const subject = row.recommendation === "BLOCK" ? `Seller ${row.subjectLabel.slice(0, 10)}…` : row.subjectLabel;
        // The card a BLOCK opens lists its reasons and has no link to the record.
        const why = verdictWhy(row);
        return (
          <button key={v} type="button" className={s.sampleRow} onClick={() => askWorkbench({ path: row.href, subject })}>
            {pill}
            <span className={s.sampleSubject}>
              {v === "BLOCK" ? subject : <SplitUrl url={subject} s={s} />}
            </span>
            <span className={s.sampleWhy}>{v === "BLOCK" && why === "see the record" ? "select to see why" : why}</span>
          </button>
        );
      })}
    </div>
  );
}
