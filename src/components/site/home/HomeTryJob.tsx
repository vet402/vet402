"use client";

import Link from "next/link";
import { useRef, useState, type FormEvent, type ReactNode } from "react";
import { track } from "@/lib/analytics";
import { verdictNextStep } from "@/lib/decision/verdict-next-step";
import { formatPriceUsd, retestHrefFor, withHttpsScheme } from "@/components/site/home/PasteCheck";
import { VerdictPill, type PillVerdict } from "@/components/site/home/VerdictPill";

/**
 * The working box of the first screen: a job in plain words, or one x402 URL.
 * It reads the two public keyless routes and nothing else. It never pays, and it calls nothing until the visitor asks.
 */

const JOBS = ["web search", "weather", "token price"] as const;
const LIMITS = ["0.01", "0.05", "0.25", "1.00"] as const;
/** At most this many sellers are checked for one job, so a search cannot use up the free checks of the day. */
const MAX_CHECKS = 3;
const TIMEOUT_MS = 12_000;

const TIMED_OUT = "This took too long and was stopped. Try again.";
const OFFLINE = "Couldn't reach vet402. Check your connection, then try again.";
const DAILY_LIMIT = "Today's free checks are used up. They return at 00:00 UTC, or get a free key.";
const BUSY = "Too many tries. Wait a minute, then try again.";
const UNREADABLE = "vet402 couldn't read this right now. Try again shortly.";

type Alternative = {
  url: string;
  price_usd?: number | null;
  delivered_30d: number;
  paid_attempts_30d: number;
  record_url?: string | null;
  call_with?: { method?: string } | null;
};
type Check = {
  recommendation?: string | null;
  reason_codes?: string[];
  reasons?: Array<{ code: string; text: string }>;
  delivery?: { paid_attempts?: number; delivered?: number; window_days?: number };
  not_in_catalog?: boolean;
  record_url?: string | null;
};
type Shown = { url: string; priceUsd: number | null; check: Check };
type State =
  | { at: "idle" }
  | { at: "loading"; text: string }
  | { at: "message"; text: string; href?: string; link?: string }
  | { at: "found"; shown: Shown; others: Alternative[] };

class Stop extends Error {
  constructor(
    message: string,
    readonly kind: "timeout" | "429" | "other",
  ) {
    super(message);
  }
}

async function readJson<T>(path: string, signal: AbortSignal): Promise<{ status: number; body: T | null }> {
  let res: Response;
  try {
    res = await fetch(path, { signal });
  } catch {
    throw signal.aborted ? new Stop(TIMED_OUT, "timeout") : new Stop(OFFLINE, "other");
  }
  const body = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (signal.aborted) throw new Stop(TIMED_OUT, "timeout");
  if (res.status === 402 || (res.status === 429 && body?.error === "keyless_daily_limit")) throw new Stop(DAILY_LIMIT, "other");
  if (res.status === 429) throw new Stop(BUSY, "429");
  if (res.status === 400) return { status: 400, body: null };
  if (!res.ok || !body) throw new Stop(UNREADABLE, "other");
  return { status: res.status, body };
}

function pillOf(check: Check): PillVerdict {
  const v = check.recommendation;
  return v === "ALLOW" || v === "WARN" || v === "BLOCK" ? v : "NONE";
}

function splitUrl(url: string): { host: string; path: string } {
  try {
    const u = new URL(url);
    return { host: u.hostname, path: u.pathname === "/" ? "" : u.pathname };
  } catch {
    return { host: url, path: "" };
  }
}

/** Only pages of vet402.com are linked as a record. The API answer is data, so its link is checked here. */
function recordHref(url: string | null | undefined): string | null {
  try {
    const u = new URL(url ?? "");
    if (u.protocol !== "https:" || u.hostname !== "vet402.com" || u.username || u.password) return null;
    const path = u.pathname;
    if (path[0] !== "/" || path[1] === "/" || path.includes("\\") || path.includes("//")) return null;
    const folded = path.toLowerCase();
    if (folded === "/api" || folded.startsWith("/api/") || folded.endsWith(".csv") || folded.includes(".csv/")) return null;
    return path + u.search;
  } catch {
    return null;
  }
}

function httpsWithoutUserinfo(raw: string): string | null {
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:") return null;
    u.username = "";
    u.password = "";
    return u.href;
  } catch {
    return null;
  }
}

function looksLikeUserinfoUrl(raw: string): boolean {
  const v = withHttpsScheme(raw);
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(v)) return false;
  try {
    const u = new URL(v);
    return Boolean(u.username || u.password);
  } catch {
    return v.includes("@");
  }
}

/** A user name and password typed with the URL are kept out of the request. The query stays, because it can be part of the listing. */
function urlOf(text: string): URL | null {
  const v = withHttpsScheme(text);
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(v)) return null;
  if (/\s/.test(v)) return null;
  try {
    const u = new URL(v);
    u.username = "";
    u.password = "";
    return u;
  } catch {
    return null;
  }
}

export function HomeTryJob({
  s,
  latest,
  initialNeed = "",
}: {
  s: Record<string, string>;
  /** The newest delivered purchase, drawn by the server. Shown until the visitor asks for something. */
  latest: ReactNode;
  initialNeed?: string;
}) {
  const [text, setText] = useState(initialNeed);
  const [limit, setLimit] = useState<string>("0.05");
  const [state, setState] = useState<State>({ at: "idle" });
  const run = useRef<AbortController | null>(null);

  async function checkUrl(url: string, method: string | undefined, signal: AbortSignal): Promise<Check | null> {
    const checkTarget = httpsWithoutUserinfo(url);
    if (!checkTarget) return null;
    const q = `url=${encodeURIComponent(checkTarget)}${method ? `&method=${encodeURIComponent(method)}` : ""}`;
    return (await readJson<Check>(`/api/v1/check?${q}`, signal)).body;
  }

  async function byUrl(url: URL, signal: AbortSignal): Promise<State> {
    if (url.protocol !== "https:") return { at: "message", text: "vet402 checks https URLs. Start the URL with https://." };
    const check = await checkUrl(url.href, undefined, signal);
    if (!check) return { at: "message", text: "That URL can't be checked. Paste the full https URL." };
    return { at: "found", shown: { url: url.href, priceUsd: null, check }, others: [] };
  }

  async function byJob(job: string, maxUsd: string, signal: AbortSignal): Promise<State> {
    const q = new URLSearchParams({ q: job, call: "plain_get", max_usd: maxUsd, pay_network: "base", pay_asset: "USDC" });
    const found = await readJson<{ alternatives?: Alternative[] }>(`/api/v1/find?${q}`, signal);
    if (found.status === 400) {
      return { at: "message", text: "That search could not be read. Use 3 to 80 characters, or paste an https URL." };
    }
    const list = found.body?.alternatives ?? [];
    if (list.length === 0) {
      return { at: "message", text: `Nothing delivered for "${job}" at $${maxUsd} or less. Try a job below, or raise the limit.` };
    }
    let first: Shown | null = null;
    for (const alt of list.slice(0, MAX_CHECKS)) {
      const safeUrl = httpsWithoutUserinfo(alt.url);
      const check = await checkUrl(alt.url, alt.call_with?.method, signal);
      if (!check || !safeUrl) continue;
      const shown: Shown = { url: safeUrl, priceUsd: alt.price_usd ?? null, check };
      first ??= shown;
      if (check.recommendation === "ALLOW") {
        first = shown;
        break;
      }
    }
    if (!first) throw new Stop(UNREADABLE, "other");
    const picked = first;
    const others = list
      .flatMap((a) => {
        const safeUrl = httpsWithoutUserinfo(a.url);
        if (!safeUrl || safeUrl === picked.url) return [];
        return [{ ...a, url: safeUrl }];
      })
      .slice(0, 4);
    return { at: "found", shown: picked, others };
  }

  async function start(raw: string, maxUsd = limit) {
    const value = raw.trim();
    run.current?.abort();
    run.current = null;
    if (value.length < 3) {
      setState({ at: "message", text: "Name a job, for example web search." });
      return;
    }
    if (urlOf(value) === null && looksLikeUserinfoUrl(value)) {
      setState({ at: "message", text: "That URL can't be checked. Paste the full https URL." });
      return;
    }
    const ac = new AbortController();
    run.current = ac;
    const timer = setTimeout(() => ac.abort(), TIMEOUT_MS);
    const url = urlOf(value);
    track("home_paste_submit", { r: "internal" });
    setState({ at: "loading", text: url ? "Reading its record" : "Looking for one that delivered" });
    let next: State;
    try {
      next = url ? await byUrl(url, ac.signal) : await byJob(value.slice(0, 80), maxUsd, ac.signal);
      if (next.at === "found") {
        const v = pillOf(next.shown.check);
        track("home_result_state", { r: v === "NONE" ? "none" : "record" });
        if (v !== "NONE") track("home_verdict", { verdict: v });
      }
    } catch (e) {
      const stop = e instanceof Stop ? e : new Stop(UNREADABLE, "other");
      next = { at: "message", text: stop.message, ...(stop.message === DAILY_LIMIT ? { href: "/signup", link: "Get a free key" } : {}) };
      if (run.current === ac) track("home_paste_error", { kind: stop.kind });
    } finally {
      clearTimeout(timer);
    }
    // A newer search replaced this one. Its answer is the one on screen.
    if (run.current === ac) setState(next);
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    void start(text);
  }

  const loading = state.at === "loading";
  return (
    <div className={s.try} id="lp-check">
      <form onSubmit={onSubmit} action="/" method="get" noValidate role="search">
        <label htmlFor="lp-paste-url" className={s.tryLabel}>
          What does your agent need?
        </label>
        <div className={s.tryRow}>
          <input
            id="lp-paste-url"
            name="q"
            type="text"
            className={s.tryInput}
            value={text}
            placeholder="A job or an API URL"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            maxLength={2048}
            onChange={(e) => setText(e.target.value)}
          />
          <button type="submit" className={s.tryGo}>
            Find
          </button>
        </div>
        <div className={s.tryChips}>
          {JOBS.map((job) => (
            <button
              key={job}
              type="button"
              className={s.chip}
              onClick={() => {
                track("home_cta", { target: "try_example" });
                setText(job);
                void start(job);
              }}
            >
              {job}
            </button>
          ))}
          <label className={s.limit}>
            <span>Max</span>
            <select value={limit} onChange={(e) => setLimit(e.target.value)}>
              {LIMITS.map((l) => (
                <option key={l} value={l}>
                  ${l}
                </option>
              ))}
            </select>
          </label>
        </div>
      </form>
      <div className={s.tryOut} aria-live="polite" aria-busy={loading}>
        {state.at === "idle" ? latest : null}
        {state.at === "loading" ? (
          <p className={s.tryWait}>
            <span className={s.spin} aria-hidden="true" />
            {state.text}
          </p>
        ) : null}
        {state.at === "message" ? (
          <p className={s.tryMsg}>
            {state.text} {state.href ? <Link href={state.href}>{state.link}</Link> : null}
          </p>
        ) : null}
        {state.at === "found" ? <Result shown={state.shown} others={state.others} s={s} /> : null}
      </div>
    </div>
  );
}

function Result({ shown, others, s }: { shown: Shown; others: Alternative[]; s: Record<string, string> }) {
  const { check, url, priceUsd } = shown;
  const verdict = pillOf(check);
  const { host, path } = splitUrl(url);
  const record = recordHref(check.record_url);
  const delivery = check.delivery;
  const hasDelivery =
    typeof delivery?.paid_attempts === "number" && typeof delivery?.delivered === "number";
  // An ALLOW needs no list of reasons here. The record page has them.
  const reasons = verdict === "ALLOW" ? [] : (check.reasons ?? []).slice(0, 3);
  return (
    <div className={s.card}>
      <div className={s.cardTop}>
        <VerdictPill verdict={verdict} s={s} />
        {priceUsd !== null ? (
          <span className={s.price}>
            {formatPriceUsd(priceUsd)} <small>a call</small>
          </span>
        ) : null}
      </div>
      <p className={s.seller}>
        {host}
        <span>{path}</span>
      </p>
      <p className={s.fact}>
        {verdict === "NONE"
          ? check.recommendation != null && check.recommendation !== ""
            ? "This answer did not include ALLOW, WARN, or BLOCK."
            : check.not_in_catalog
              ? "This URL is not in the vet402 catalog."
              : "vet402 has not paid this one yet."
          : hasDelivery
            ? `Delivered ${delivery.delivered} of ${delivery.paid_attempts} paid tests${delivery.window_days ? ` in ${delivery.window_days} days` : ""}.`
            : "The verdict is in. The paid-test count was not in the answer."}
      </p>
      {verdict === "WARN" || verdict === "BLOCK" ? <p className={s.fact}>{verdictNextStep(verdict, check.reason_codes)}</p> : null}
      <p className={s.cardLinks}>
        {verdict === "NONE" ? <Link href={retestHrefFor(url)}>Ask for a free test</Link> : null}
        {record ? (
          <Link href={record} prefetch={false}>
            See the record
          </Link>
        ) : null}
      </p>
      {reasons.length > 0 || others.length > 0 || verdict === "ALLOW" ? (
        <details className={s.more}>
          <summary>{others.length > 0 ? `${others.length} more that delivered` : "Before you pay"}</summary>
          {reasons.length > 0 ? (
            <ul>
              {reasons.map((r) => (
                <li key={r.code}>{r.text}</li>
              ))}
            </ul>
          ) : null}
          {others.length > 0 ? (
            <ul className={s.others}>
              {others.map((a) => {
                const o = splitUrl(a.url);
                const href = recordHref(a.record_url);
                const name = `${o.host}${o.path}`;
                return (
                  <li key={a.url}>
                    {href ? (
                      <Link href={href} prefetch={false}>
                        {name}
                      </Link>
                    ) : (
                      <span>{name}</span>
                    )}
                    <span>{a.price_usd != null ? formatPriceUsd(a.price_usd) : ""}</span>
                  </li>
                );
              })}
            </ul>
          ) : null}
          {verdict === "ALLOW" ? <p>{verdictNextStep("ALLOW")}</p> : null}
        </details>
      ) : null}
    </div>
  );
}
