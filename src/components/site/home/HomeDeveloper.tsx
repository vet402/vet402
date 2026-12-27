"use client";

import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import Link from "next/link";
import { searchText, urlOf } from "@/lib/home/typed-url";
import { LP_CHECKS } from "@/lib/home/lp-copy";
import { readBodyCapped } from "@/lib/net/read-capped";

type Answer = { at: "idle" } | { at: "loading" } | { at: "error"; text: string } | { at: "json"; text: string };
const FAILED = "Could not load the public record. Try again.";
const MAX_ANSWER_BYTES = 1_000_000;
const LIMITED = "Free keyless limit reached. See pricing for more checks.";
const OFFLINE = "Couldn't reach vet402. Check your connection, then try again.";
const TIMED_OUT = "This took too long and was stopped. Try again.";
const BUSY = "Too many tries. Wait a minute, then try again.";
const NOT_READ = "That could not be read. Paste a full https URL, or search with 3 to 80 characters.";

/** Reads one public route and shows its answer as it came. Nothing is filled in when it fails. */
async function ask(path: string): Promise<Answer> {
  try {
    const res = await fetch(path, { signal: AbortSignal.timeout(12_000), cache: "no-store" });
    if (res.status === 402) return { at: "error", text: LIMITED };
    const body: unknown = JSON.parse(await readBodyCapped(res, MAX_ANSWER_BYTES));
    if (res.status === 400) {
      // The API names the part it refused, for example an unknown network.
      const { reason, message } = (body ?? {}) as { reason?: unknown; message?: unknown };
      if (typeof reason === "string") return { at: "error", text: `Not accepted: ${reason.replaceAll("_", " ")}.` };
      return { at: "error", text: typeof message === "string" ? message : NOT_READ };
    }
    if (res.status === 429) return { at: "error", text: (body as { error?: string } | null)?.error === "keyless_daily_limit" ? LIMITED : BUSY };
    if (!res.ok) return { at: "error", text: FAILED };
    return { at: "json", text: JSON.stringify(body, null, 2) };
  } catch (e) {
    if ((e as { name?: string } | null)?.name === "TimeoutError") return { at: "error", text: TIMED_OUT };
    return { at: "error", text: e instanceof TypeError ? OFFLINE : FAILED };
  }
}

function Inspector({ answer, s }: { answer: Answer; s: Record<string, string> }) {
  const box = useRef<HTMLDivElement | null>(null);
  // On a phone the answer sits below the list, so it comes into view when a request starts or is refused.
  useEffect(() => {
    if (answer.at === "loading" || answer.at === "error") box.current?.scrollIntoView?.({ block: "nearest" });
  }, [answer]);
  return (
    <div ref={box} className={s.code}>
      <div className={s.codeHead}>
        <span>Response JSON</span>
        {answer.at === "error" && answer.text === LIMITED ? <Link href="/pricing">See pricing</Link> : null}
      </div>
      <pre className={s.codeBody} tabIndex={0}>
        {answer.at === "json" || answer.at === "error" ? answer.text : answer.at === "loading" ? "Checking the public record…" : ""}
      </pre>
      <p className="sr-only" aria-live="polite">
        {answer.at === "json" ? "Response loaded." : answer.at === "error" ? answer.text : answer.at === "loading" ? "Checking the public record…" : ""}
      </p>
    </div>
  );
}

export function HomeDeveloper({ s, children }: { s: Record<string, string>; children: ReactNode }) {
  const box = useRef<HTMLDetailsElement | null>(null);
  const checkRun = useRef(0);
  const findRun = useRef(0);
  const checkSent = useRef("");
  const findSent = useRef("");
  const [tab, setTab] = useState<"check" | "find">("check");
  const [url, setUrl] = useState("");
  const [plain, setPlain] = useState(true);
  const [answer, setAnswer] = useState<Answer>({ at: "idle" });
  const [found, setFound] = useState<Answer>({ at: "idle" });

  useEffect(() => {
    const open = () => {
      if (window.location.hash !== "#lp-developers" || !box.current || box.current.open) return;
      box.current.open = true;
      // The browser aimed at the closed, shorter page. Aim again now that the section has its full height.
      box.current.scrollIntoView();
    };
    open();
    // A second press on the same link changes no hash, so the link itself is watched as well.
    const again = (e: MouseEvent) => {
      if ((e.target as Element | null)?.closest?.('a[href="#lp-developers"]')) setTimeout(open);
    };
    window.addEventListener("hashchange", open);
    document.addEventListener("click", again);
    return () => {
      window.removeEventListener("hashchange", open);
      document.removeEventListener("click", again);
    };
  }, []);

  async function onCheck(e: FormEvent) {
    e.preventDefault();
    const target = urlOf(url);
    // What was typed may hold a key. The box shows what is sent.
    if (target && target.href !== url) setUrl(target.href);
    if (!target || target.protocol !== "https:") {
      checkRun.current++;
      setAnswer({ at: "error", text: NOT_READ });
      return;
    }
    // A second press on the same request would spend another free check for the same answer.
    if (answer.at === "loading" && checkSent.current === target.href) return;
    checkSent.current = target.href;
    const mine = ++checkRun.current;
    setAnswer({ at: "loading" });
    const next = await ask(`/api/v1/check?url=${encodeURIComponent(target.href)}`);
    // A newer request replaced this one. Its answer is the one on screen.
    if (checkRun.current === mine) setAnswer(next);
  }

  async function onFind(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const job = searchText(String(f.get("q"))).trim();
    const box = e.currentTarget.elements.namedItem("q");
    if (box instanceof HTMLInputElement && box.value !== job) box.value = job;
    const q = new URLSearchParams({
      q: job,
      pay_network: String(f.get("network")),
      pay_asset: String(f.get("asset")),
    });
    // The API reads a price limit together with plain GET only.
    if (plain) {
      q.set("call", "plain_get");
      q.set("max_usd", String(f.get("max")));
    }
    if (found.at === "loading" && findSent.current === q.toString()) return;
    findSent.current = q.toString();
    const mine = ++findRun.current;
    setFound({ at: "loading" });
    const next = await ask(`/api/v1/find?${q}`);
    if (findRun.current === mine) setFound(next);
  }

  return (
    <details ref={box} id="lp-developers" className={`${s.panel} ${s.dev}`}>
      <summary>Developer details</summary>
      <div className={s.devBody}>
        <div className={s.tabs} role="group" aria-label="Developer details">
          {(["check", "find"] as const).map((t) => (
            <button key={t} type="button" aria-pressed={tab === t} className={s.tab} onClick={() => setTab(t)}>
              {t === "check" ? "Check details" : "Find an API"}
            </button>
          ))}
        </div>
        <div className={s.devGrid} hidden={tab !== "check"}>
            <div>
              <form className={s.askRow} onSubmit={onCheck}>
                <input className={s.input} aria-label="API URL" placeholder="API URL" maxLength={2048} value={url} onChange={(e) => setUrl(e.target.value)} autoCapitalize="none" spellCheck={false} />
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
        <div className={s.devGrid} hidden={tab !== "find"}>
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
                <input className={s.input} name="max" defaultValue="0.05" inputMode="decimal" required disabled={!plain} />
              </label>
              <label className={s.tick}>
                <input type="checkbox" checked={plain} onChange={(e) => setPlain(e.target.checked)} /> Plain GET only (needed for a max price)
              </label>
              <button type="submit" className={s.btnQuiet}>
                Find
              </button>
            </form>
            <Inspector answer={found} s={s} />
        </div>
        {children}
      </div>
    </details>
  );
}
