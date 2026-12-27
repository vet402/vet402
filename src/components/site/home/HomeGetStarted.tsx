"use client";

import { useRef, useState, type KeyboardEvent } from "react";
import { CopyPromptButton } from "@/components/site/home/CopyPromptButton";
import type { GetStartedTab } from "@/lib/home/get-started-snippets";

/** Code tabs of the home page. The snippets come from the server, so this file ships no copy of them twice. */
export function HomeGetStarted({ tabs, s }: { tabs: GetStartedTab[]; s: Record<string, string> }) {
  const [active, setActive] = useState(0);
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const tab = tabs[active]!;

  function onKeyDown(e: KeyboardEvent) {
    const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (step === 0) return;
    e.preventDefault();
    const next = (active + step + tabs.length) % tabs.length;
    setActive(next);
    refs.current[next]?.focus();
  }

  return (
    <div className={s.codeCol}>
      <div className={s.tabs} role="tablist" aria-label="Ways to connect" onKeyDown={onKeyDown}>
        {tabs.map((t, i) => (
          <button
            key={t.id}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="tab"
            id={`lp-tab-${t.id}`}
            aria-selected={i === active}
            aria-controls="lp-tab-panel"
            tabIndex={i === active ? 0 : -1}
            className={s.tab}
            onClick={() => setActive(i)}
          >
            {t.label}
          </button>
        ))}
      </div>
      <p className={s.codeHint}>{tab.hint}</p>
      <div className={s.code}>
        <div className={s.codeHead}>
          <span>{tab.lang}</span>
          <CopyPromptButton key={tab.id} text={tab.code} label="Copy" className={s.copy} fallbackClassName={s.manualCopy} />
        </div>
        <pre role="tabpanel" id="lp-tab-panel" aria-labelledby={`lp-tab-${tab.id}`} tabIndex={0} className={s.codeBody}>
          <code>{tab.code}</code>
        </pre>
      </div>
    </div>
  );
}
