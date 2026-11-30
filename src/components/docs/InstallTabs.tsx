"use client";

import { useRef, useState, type KeyboardEvent } from "react";
import CodeBlock from "@/components/docs/CodeBlock";
import type { InstallTab } from "@/lib/docs/mcp-install-tabs";
import styles from "./InstallTabs.module.css";

/**
 * /docs/mcp の導入タブ（2026-11-30・A-L7 R5）。/connect の ConnectChooser と同じ WAI-ARIA の tabs:
 * 矢印キーで移動、Home / End で端へ。パネルは全部 DOM に置き、選ばれていないものは hidden
 * （JS が動かない読み手とクローラにも全部の手順が届く）。色は黒・白・灰だけ。
 */
export default function InstallTabs({ tabs }: { tabs: readonly InstallTab[] }) {
  const [active, setActive] = useState(0);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);

  const onKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    const last = tabs.length - 1;
    const next =
      e.key === "ArrowRight" ? (active === last ? 0 : active + 1)
      : e.key === "ArrowLeft" ? (active === 0 ? last : active - 1)
      : e.key === "Home" ? 0
      : e.key === "End" ? last
      : null;
    if (next === null) return;
    e.preventDefault();
    setActive(next);
    buttons.current[next]?.focus();
  };

  return (
    <div className={styles.wrap}>
      <div role="tablist" aria-label="Choose your client" className={styles.tablist}>
        {tabs.map((t, i) => (
          <button
            key={t.id}
            ref={(el) => {
              buttons.current[i] = el;
            }}
            type="button"
            role="tab"
            id={`install-tab-${t.id}`}
            aria-selected={i === active}
            aria-controls={`install-panel-${t.id}`}
            tabIndex={i === active ? 0 : -1}
            onClick={() => setActive(i)}
            onKeyDown={onKey}
            className={styles.tab}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tabs.map((t, i) => (
        <div
          key={t.id}
          role="tabpanel"
          id={`install-panel-${t.id}`}
          aria-labelledby={`install-tab-${t.id}`}
          hidden={i !== active}
          className={styles.panel}
        >
          <p className={`${styles.intro} text-brand`}>{t.intro}</p>
          <CodeBlock label={t.codeLabel} code={t.code} />
          {t.link ? (
            <p className={`${styles.intro} text-brand`}>
              <a href={t.link.href} className="doc-link">
                {t.link.label}
              </a>
            </p>
          ) : null}
          {t.after ? <p className={`${styles.intro} text-brand`}>{t.after}</p> : null}
        </div>
      ))}
    </div>
  );
}
