"use client";

import { useState } from "react";
import {
  GET_STARTED_TAB_HINT,
  GET_STARTED_TAB_LABEL,
  getStartedCode,
  type GetStartedTab,
} from "@/lib/home/get-started-snippets";
import { PromptCopyButton } from "@/components/docs/PromptCopyButton";

const TABS: GetStartedTab[] = ["agent-mcp", "hosted-mcp", "sdk", "rest"];

const PHASES = [
  {
    n: 1,
    title: "Before you pay",
    body: "Name the job. Get sellers that delivered in a paid test.",
  },
  {
    n: 2,
    title: "While you pay",
    body: "Set a budget. Payments made through the vet402 tools stop at your limit, or wait for your wallet to approve.",
  },
  {
    n: 3,
    title: "After you pay",
    body: "See if the money reached the right seller, and check the signed receipt yourself.",
  },
] as const;

type Styles = Record<string, string>;

export function HomeGetStarted({ s }: { s: Styles }) {
  const [tab, setTab] = useState<GetStartedTab>("agent-mcp");
  const code = getStartedCode(tab);
  return (
    <section id="lp-get-started" aria-labelledby="lp-get-started-title" className={s.section}>
      <h2 id="lp-get-started-title" className={s.h2}>
        One place, from search to receipt
      </h2>
      <div className={s.getStartedPhases}>
        {PHASES.map((p) => (
          <SettingsRow key={p.n} phase={p} s={s} />
        ))}
      </div>
      <div className={s.getStartedCard}>
        <div className={s.getStartedTabs} role="tablist" aria-label="Integration path">
          {TABS.map((id) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              className={tab === id ? s.getStartedTabOn : s.getStartedTab}
              onClick={() => setTab(id)}
            >
              {GET_STARTED_TAB_LABEL[id]}
            </button>
          ))}
        </div>
        <p className={s.getStartedHint}>{GET_STARTED_TAB_HINT[tab]}</p>
        <div className={s.getStartedCodeWrap}>
          <pre className={s.getStartedCode}>
            <code>{code}</code>
          </pre>
          <PromptCopyButton prompt={code} label="Copy" />
        </div>
      </div>
    </section>
  );
}

function SettingsRow({ phase, s }: { phase: (typeof PHASES)[number]; s: Styles }) {
  return (
    <article className={s.getStartedPhase}>
      <span className={s.getStartedPhaseN}>{phase.n}</span>
      <div>
        <h3 className={s.getStartedPhaseTitle}>{phase.title}</h3>
        <p className={s.body}>{phase.body}</p>
      </div>
    </article>
  );
}