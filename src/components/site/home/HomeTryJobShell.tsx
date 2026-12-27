"use client";

import { useState } from "react";
import { PasteCheck } from "@/components/site/home/PasteCheck";
import type { ReactNode } from "react";

type Styles = Record<string, string>;

export function HomeTryJobShell({
  s,
  latestCard,
  initialNeed = "",
}: {
  s: Styles;
  latestCard: ReactNode;
  initialNeed?: string;
}) {
  const [active, setActive] = useState(initialNeed.length > 0);
  return (
    <div id="lp-find" className={s.tryJobShell}>
      <header className={s.tryJobHead}>
        <h2 className={s.tryJobTitle}>Try a job</h2>
        <p className={s.tryJobAside}>live search, no payment</p>
      </header>
      <div className={s.tryJobInner}>
        <PasteCheck cls={s} layout="tryJob" initialNeed={initialNeed} onActivity={() => setActive(true)} />
        {!active ? latestCard : null}
      </div>
    </div>
  );
}