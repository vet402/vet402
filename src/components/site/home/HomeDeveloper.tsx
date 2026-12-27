"use client";

import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { withHttpsScheme } from "@/components/site/home/PasteCheck";
import { LP_CHECKS } from "@/lib/home/lp-copy";
import { readBodyCapped } from "@/lib/net/read-capped";

type Answer = { at: "idle" } | { at: "loading" } | { at: "error"; text: string } | { at: "json"; text: string };
const FAILED = "Could not load the public record. Try again.";
const MAX_ANSWER_BYTES = 1_000_000;
const LIMITED = "Free keyless limit reached. See pricing for more checks.";

/** Reads one public route and shows its answer as it came. Nothing is filled in when it fails. */
async function ask(path: string): Promise<Answer> {
  try {
    const res = await fetch(path, { signal: AbortSignal.timeout(12_000) });
    if (res.status === 402 || res.status === 429) return { at: "error", text: LIMITED };
    if (!res.ok) return { at: "error", text: FAILED };
    const body: unknown = JSON.parse(await readBodyCapped(res, MAX_ANSWER_BYTES));
    return { at: "json", text: JSON.stringify(body, null, 2) };
  } catch {
    return { at: "error", text: FAILED };
  }
}

function Inspector({ answer, s }: { answer: Answer; s: Record<string, string> }) {
  return (
    <div className={s.code}>
      <div className={s.codeHead}>
        <span>Response JSON</span>
      </div>
      <pre className={s.codeBody} tabIndex={0} aria-live="polite">
        {answer.at === "json" ? answer.text : answer.at === "error" ? answer.text : answer.at === "loading" ? "Checking the public record…" : ""}
      </pre>
    </div>
  );
}

export function HomeDeveloper({ s, children }: { s: Record<string, string>; children: ReactNode }) {
  const box = useRef<HTMLDetailsElement | null>(null);
  const [tab, setTab] = useState<"check" | "find">("check");
  const [url, setUrl] = useState("");
  const [answer, setAnswer] = useState<Answer>({ at: "idle" });
  const [found, setFound] = useState<Answer>({ at: "idle" });

  useEffect(() => {
    const open = () => {
      if (window.location.hash === "#lp-developers" && box.current) box.current.open = true;
    };
    open();
    window.addEventListener("hashchange", open);
    return () => window.removeEventListener("hashchange", open);
  }, []);

  async function onCheck(e: FormEvent) {
    e.preventDefault();
    if (!url.trim()) return;
    setAnswer({ at: "loading" });
    setAnswer(await ask(`/api/v1/check?url=${encodeURIComponent(withHttpsScheme(url.trim()))}`));
  }

  async function onFind(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const q = new URLSearchParams({
      q: String(f.get("q")),
      pay_network: String(f.get("network")),
      pay_asset: String(f.get("asset")),
      max_usd: String(f.get("max")),
    });
    if (f.get("plain")) q.set("call", "plain_get");
    setFound({ at: "loading" });
    setFound(await ask(`/api/v1/find?${q}`));
  }

  return (
    <details ref={box} id="lp-developers" className={`${s.panel} ${s.dev}`}>
      <summary>Developer details</summary>
      <div className={s.devBody}>
        <div className={s.tabs} role="tablist" aria-label="Developer details">
          {(["check", "find"] as const).map((t) => (
            <button key={t} type="button" role="tab" aria-selected={tab === t} className={s.tab} onClick={() => setTab(t)}>
              {t === "check" ? "Check details" : "Find an API"}
            </button>
          ))}
        </div>
        {tab === "check" ? (
          <div className={s.devGrid}>
            <div>
              <form className={s.askRow} onSubmit={onCheck}>
                <input className={s.input} aria-label="API URL" placeholder="API URL" value={url} onChange={(e) => setUrl(e.target.value)} autoCapitalize="none" spellCheck={false} />
                <button type="submit" className={s.btnQuiet}>
                  Check
                </button>
              </form>
              <dl className={s.defs}>
                {LP_CHECKS.map((c) => (
                  <div key={c.name}>
                    <dt className={"code" in c ? s.monoName : undefined}>{c.name}</dt>
                    <dd>{c.text}</dd>
                  </div>
                ))}
              </dl>
            </div>
            <Inspector answer={answer} s={s} />
          </div>
        ) : (
          <div className={s.devGrid}>
            <form className={s.filters} onSubmit={onFind}>
              <label>
                What does your agent need?
                <input className={s.input} name="q" defaultValue="web search" minLength={3} maxLength={80} required />
              </label>
              <label>
                Network
                <input className={s.input} name="network" defaultValue="base" required />
              </label>
              <label>
                Asset
                <input className={s.input} name="asset" defaultValue="USDC" required />
              </label>
              <label>
                Max price (USD)
                <input className={s.input} name="max" defaultValue="0.05" inputMode="decimal" required />
              </label>
              <label className={s.tick}>
                <input type="checkbox" name="plain" defaultChecked /> Plain GET only
              </label>
              <button type="submit" className={s.btnQuiet}>
                Find
              </button>
            </form>
            <Inspector answer={found} s={s} />
          </div>
        )}
        {children}
      </div>
    </details>
  );
}
