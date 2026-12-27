"use client";

import { useState } from "react";
import { LP_STAGES } from "@/lib/home/lp-copy";

/** Six stages. On a phone the comparison column stays folded until asked for. */
export function HomeStages({ s, labelledBy }: { s: Record<string, string>; labelledBy: string }) {
  const [compare, setCompare] = useState(false);
  return (
    <>
      <div className={s.table} role="table" aria-labelledby={labelledBy} data-compare={compare ? "on" : "off"}>
        <div role="row" className={s.tableHead}>
          <span role="columnheader">Stage</span>
          <span role="columnheader">On your own</span>
          <span role="columnheader">With vet402</span>
        </div>
        {LP_STAGES.map((row) => (
          <div role="row" key={row.stage}>
            <span role="cell">{row.stage}</span>
            <span role="cell" data-label="On your own">
              {row.own}
            </span>
            <span role="cell" data-label="With vet402">
              {row.vet}
            </span>
          </div>
        ))}
      </div>
      <button type="button" className={s.compareBtn} aria-pressed={compare} onClick={() => setCompare((v) => !v)}>
        {compare ? "Hide the comparison" : "Compare with doing it on your own"}
      </button>
    </>
  );
}
