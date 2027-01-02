"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent, type PointerEvent } from "react";
import { track } from "@/lib/analytics";
import { formatPriceUsd } from "@/components/site/home/PasteCheck";
import { withHttpsScheme } from "@/lib/ids/url-text";
import type { PillVerdict } from "@/components/site/home/VerdictPill";
import { PaymentGate, StampSeal, toneClass, type GateTone } from "@/components/site/home/LpMark";
import { LP_FLOW, LP_FLOW_SCOPE } from "@/lib/home/lp-copy";
import { WORKBENCH_ASK, type WorkbenchAsk } from "@/lib/home/lp-events";
import { HOME_TRY_LINE } from "@/lib/og/home-copy";
import { OWN_LIST_LINE, shortReason } from "@/lib/home/short-reason";
import { searchText, urlOf } from "@/lib/home/typed-url";
import { buyPrompt } from "@/lib/home/buy-prompt";
import { CopyPromptButton } from "@/components/site/home/CopyPromptButton";
import { SplitUrl } from "@/components/site/home/SplitUrl";
import { findJobPath } from "@/lib/home/find-job-path";
import { HOME_LIMITS, jobsWithin, type HomeJob } from "@/lib/home/home-jobs";

/**
 * The working box of the first screen: a job in plain words, or one x402 URL.
 * It reads the two public keyless routes and nothing else. It never pays, and it calls nothing until the visitor asks.
 */

const JOBS = ["web search", "news", "exchange rate"] as const;
/** With no result, this many jobs that do find an API are offered in the card. The full list is under the box. */
const MAX_OFFERED = 8;
/** At most this many sellers are checked for one job, so a search cannot use up the free checks of the day. */
const MAX_CHECKS = 3;
const TIMEOUT_MS = 12_000;

const TIMED_OUT = "This took too long and was stopped. Try again.";
const OFFLINE = "Couldn't reach vet402. Check your connection, then try again.";
const DAILY_LIMIT = "Free keyless limit reached. See pricing for more checks.";
const BUSY = "Too many tries. Wait a minute, then try again.";
const UNREADABLE = "Could not load the public record. Try again.";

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
  reasons?: Array<{ code: string; text: string; max_recommendation?: string }>;
  delivery?: { paid_attempts?: number; delivered?: number; window_days?: number };
  not_in_catalog?: boolean;
  same_host_listings?: Array<{ url: string; method?: string | null; record_url?: string | null }>;
  record_url?: string | null;
};
type Shown = { url: string; priceUsd: number | null; check: Check; method: string | null; maxUsd: string | null; searched?: true };
type State =
  | { at: "idle" }
  | { at: "loading"; text: string }
  | { at: "message"; text: string; href?: string; link?: string; empty?: true; maxUsd?: string }
  | { at: "found"; shown: Shown; others: Alternative[] };

/** Only the daily limit has somewhere to go. Every other stop can be tried again. */
function stopped(text: string): State {
  return text === DAILY_LIMIT ? { at: "message", text, href: "/pricing", link: "See pricing" } : { at: "message", text };
}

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
    // A browser may otherwise show a verdict it kept for some minutes.
    res = await fetch(path, { signal, cache: "no-store" });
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

/** A listed URL as it is shown and checked: https, without a user name, a password or a key. */
function listedUrl(raw: string): string | null {
  const u = urlOf(raw);
  return u?.protocol === "https:" ? u.href : null;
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

export type LatestPurchase = { host: string; path: string; amount: string; asset: string; caption: string; txUrl: string | null };

const FALLBACK: Partial<Record<GateTone, string>> = {
  WAIT: "Name a job, or paste an https URL.",
  ALLOW: "Payment terms are checked before your agent signs.",
  WARN: "Stop and review this URL before paying.",
  BLOCK: "Your agent does not pay this URL.",
};

/** The search result the server read before the visitor asked for anything. */
/** Failures that come back the same until the text in the box changes. */
const NEEDS_EDIT: ReadonlySet<string> = new Set([
  "Name a job, for example web search.",
  "That URL can't be checked. Paste the full https URL.",
  "Use 3 to 80 characters, or paste an https URL.",
  "vet402 checks https URLs. Start the URL with https://.",
  "That search could not be read. Use 3 to 80 characters, or paste an https URL.",
]);

export type FirstAnswer = { shown: Shown; caption: string; job: string };

/** The method a row of the public record was asked with. The API reads GET when the address names none. */
function methodAsked(path: string): string | null {
  const u = new URL(path, "https://vet402.com");
  return u.pathname === "/api/v1/check" ? (u.searchParams.get("method") ?? "GET").toUpperCase() : null;
}

/** An answer without one of the three verdicts is not the same as a seller vet402 has never seen. */
function noVerdictLine(check: Check): string {
  return check.recommendation != null && check.recommendation !== ""
    ? "This answer did not include ALLOW, WARN, or BLOCK."
    : "vet402 has no record of this URL.";
}

export function HomeTryJob({
  s,
  first = null,
  latest,
  jobs = [],
  initialNeed = "",
}: {
  s: Record<string, string>;
  /** A live search result with an ALLOW. Shown until the visitor asks for something. */
  first?: FirstAnswer | null;
  /** The newest delivered purchase. Shown first when the search has no ALLOW to show. */
  latest: LatestPurchase | null;
  /** The jobs that found an API at the last refresh. Empty when the record cannot be read. */
  jobs?: readonly HomeJob[];
  initialNeed?: string;
}) {
  const [text, setText] = useState(initialNeed);
  const [limit, setLimit] = useState<string>("0.05");
  const [state, setState] = useState<State>({ at: "idle" });
  const [listOpen, setListOpen] = useState(false);
  const run = useRef<AbortController | null>(null);
  const input = useRef<HTMLInputElement | null>(null);
  /** The last row asked for from the public record, so Try again repeats that and does not start a search. */
  const asked = useRef<WorkbenchAsk | null>(null);
  /** What is being asked right now. The same press again would spend another free check for the same answer. */
  const busy = useRef<string | null>(null);
  /** The limit chosen now, for the listener that was set up once. */
  const limitNow = useRef(limit);
  /** True once the visitor types or presses. A job in the address must not replace their own search. */
  const acted = useRef(false);

  async function checkUrl(url: string, method: string | undefined, signal: AbortSignal): Promise<Check | null> {
    const checkTarget = listedUrl(url);
    if (!checkTarget) return null;
    const q = `url=${encodeURIComponent(checkTarget)}${method ? `&method=${encodeURIComponent(method)}` : ""}`;
    return (await readJson<Check>(`/api/v1/check?${q}`, signal)).body;
  }

  async function byUrl(url: URL, maxUsd: string, signal: AbortSignal): Promise<State> {
    if (url.protocol !== "https:") return { at: "message", text: "vet402 checks https URLs. Start the URL with https://." };
    const check = await checkUrl(url.href, undefined, signal);
    if (!check) return { at: "message", text: "That URL can't be checked. Paste the full https URL." };
    return { at: "found", shown: { url: url.href, priceUsd: null, check, method: null, maxUsd }, others: [] };
  }

  async function byJob(job: string, maxUsd: string, signal: AbortSignal): Promise<State> {
    const q = new URLSearchParams({ q: job, call: "plain_get", max_usd: maxUsd, pay_network: "base", pay_asset: "USDC" });
    const found = await readJson<{ alternatives?: Alternative[] }>(`/api/v1/find?${q}`, signal);
    if (found.status === 400) {
      return { at: "message", text: "That search could not be read. Use 3 to 80 characters, or paste an https URL." };
    }
    const list = found.body?.alternatives ?? [];
    if (list.length === 0) {
      return { at: "message", text: "No delivered API found for this job and limit.", empty: true, maxUsd };
    }
    let first: Shown | null = null;
    for (const alt of list.slice(0, MAX_CHECKS)) {
      const safeUrl = listedUrl(alt.url);
      let check: Check | null;
      try {
        check = await checkUrl(alt.url, alt.call_with?.method, signal);
      } catch (e) {
        // One seller was read already. That answer is worth more than the error of the next one.
        if (first) break;
        throw e;
      }
      if (!check || !safeUrl) continue;
      const shown: Shown = { url: safeUrl, priceUsd: alt.price_usd ?? null, check, method: alt.call_with?.method?.toUpperCase() ?? null, maxUsd, searched: true };
      first ??= shown;
      if (check.recommendation === "ALLOW") {
        first = shown;
        break;
      }
    }
    if (!first) return { at: "message", text: "The sellers found could not be checked. Try another job, or paste an https URL." };
    const picked = first;
    const others = list
      .flatMap((a) => {
        const safeUrl = listedUrl(a.url);
        if (!safeUrl || safeUrl === picked.url) return [];
        return [{ ...a, url: safeUrl }];
      })
      .slice(0, 4);
    return { at: "found", shown: picked, others };
  }

  async function start(raw: string, maxUsd = limit) {
    const value = raw.trim();
    const key = `${value}|${maxUsd}`;
    if (busy.current === key) return;
    busy.current = null;
    asked.current = null;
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
    const url = urlOf(value);
    // A user name and password leave the box as well as the request.
    const job = url ? value : searchText(value);
    if (!url && job.length > 80) {
      setState({ at: "message", text: "Use 3 to 80 characters, or paste an https URL." });
      return;
    }
    const ac = new AbortController();
    run.current = ac;
    const timer = setTimeout(() => ac.abort(), TIMEOUT_MS);
    busy.current = key;
    const clean = url ? url.href : job;
    if (clean !== (url ? new URL(withHttpsScheme(value)).href : value)) {
      setText(clean);
    }
    track("home_paste_submit", { r: "internal" });
    setState({ at: "loading", text: "Checking the public record…" });
    let next: State;
    try {
      next = url ? await byUrl(url, maxUsd, ac.signal) : await byJob(job, maxUsd, ac.signal);
      if (next.at === "found") {
        const v = pillOf(next.shown.check);
        track("home_result_state", { r: v === "NONE" ? "none" : "record" });
        if (v !== "NONE") track("home_verdict", { verdict: v });
      }
    } catch (e) {
      const stop = e instanceof Stop ? e : new Stop(UNREADABLE, "other");
      next = stopped(stop.message);
      if (run.current === ac) track("home_paste_error", { kind: stop.kind });
    } finally {
      clearTimeout(timer);
    }
    // A newer search replaced this one. Its answer is the one on screen.
    if (run.current !== ac) return;
    busy.current = null;
    setState(next);
  }

  useEffect(() => {
    async function onAsk(e: Event) {
      const { path, subject: asGiven } = (e as CustomEvent<WorkbenchAsk>).detail;
      const subject = urlOf(asGiven)?.href ?? asGiven;
      if (busy.current === path) return;
      busy.current = path;
      acted.current = true;
      asked.current = { path, subject };
      run.current?.abort();
      const ac = new AbortController();
      run.current = ac;
      const timer = setTimeout(() => ac.abort(), TIMEOUT_MS);
      // A masked seller is not something a reader can search for, so it stays out of the box.
      setText(urlOf(subject) ? subject : "");
      setListOpen(false);
      setState({ at: "loading", text: "Checking the public record…" });
      let next: State;
      try {
        if (!path.startsWith("/api/v1/")) throw new Stop(UNREADABLE, "other");
        const check = (await readJson<Check>(path, ac.signal)).body;
        next = check ? { at: "found", shown: { url: subject, priceUsd: null, check, method: methodAsked(path), maxUsd: limitNow.current }, others: [] } : { at: "message", text: UNREADABLE };
      } catch (err) {
        next = stopped(err instanceof Stop ? err.message : UNREADABLE);
      } finally {
        clearTimeout(timer);
      }
      if (run.current !== ac) return;
      busy.current = null;
      setState(next);
    }
    window.addEventListener(WORKBENCH_ASK, onAsk);
    return () => window.removeEventListener(WORKBENCH_ASK, onAsk);
  }, []);

  // A link that carries a job, /?q=weather, is a request to search for it.
  const begin = useRef(start);
  useEffect(() => {
    // The server never sees what follows #, so a key there is taken out of the address here.
    const { pathname, search, hash } = window.location;
    if (hash.includes("=") || searchText(hash) !== hash) window.history.replaceState(null, "", pathname + search);
    if (!acted.current && initialNeed.trim().length >= 3) void begin.current(initialNeed, limitNow.current);
  }, [initialNeed]);

  function chooseLimit(l: string) {
    limitNow.current = l;
    setLimit(l);
    // The opening answer came from a job the box only hints at. Find needs the job itself.
    if (state.at === "idle" && first && !text.trim()) setText(first.job);
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    acted.current = true;
    setListOpen(false);
    void start(text);
  }

  function pick(job: string) {
    acted.current = true;
    track("home_cta", { target: "try_example" });
    setText(job);
    setListOpen(false);
    void start(job);
  }

  const loading = state.at === "loading";
  const names = jobsWithin(jobs, limit);
  const offered = state.at === "message" && state.empty ? names.filter((name) => name !== text.trim().toLowerCase()).slice(0, MAX_OFFERED) : [];
  return (
    <div className={`${s.panel} ${s.try}`} id="lp-check" tabIndex={-1} role="region" aria-label="Seller check">
      <form onSubmit={onSubmit} noValidate role="search">
        <div className={s.tryHead}>
          <label htmlFor="lp-paste-url" className={s.tryLabel}>
            <span className={s.live} aria-hidden="true" />
            What does your agent need?
          </label>
          <span className={s.tryNote}>{HOME_TRY_LINE}</span>
        </div>
        <div className={s.askRow}>
          <input
            id="lp-paste-url"
            ref={input}
            type="text"
            className={s.input}
            value={text}
            placeholder="web search"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            maxLength={2048}
            list={names.length > 0 ? "lp-jobs" : undefined}
            onChange={(e) => {
              acted.current = true;
              setText(e.target.value);
            }}
          />
          <button type="submit" className={s.btn}>
            Find
          </button>
        </div>
        {names.length > 0 ? (
          <datalist id="lp-jobs">
            {names.map((name) => (
              <option key={name} value={name} />
            ))}
          </datalist>
        ) : null}
        <div className={s.tryChips}>
          {JOBS.map((job) => (
            <Link
              key={job}
              href={findJobPath(job)}
              prefetch={false}
              className={s.chip}
              onClick={(e) => {
                if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                e.preventDefault();
                pick(job);
              }}
            >
              {job}
            </Link>
          ))}
          <span className={s.limits} role="group" aria-label="Max">
            <span>Max</span>
            {HOME_LIMITS.map((l) => (
              <button key={l} type="button" className={s.pillBtn} aria-pressed={limit === l} onClick={() => chooseLimit(l)}>
                ${l}
              </button>
            ))}
          </span>
        </div>
      </form>
      {names.length > 0 ? (
        <details className={`${s.cardFold} ${s.jobs}`} open={listOpen} onToggle={(e) => setListOpen(e.currentTarget.open)}>
          <summary>
            Jobs that find an API, up to ${limit} ({names.length})
          </summary>
          <JobChips names={names} onPick={pick} s={s} />
        </details>
      ) : null}
      <div aria-live="polite" aria-busy={loading}>
        <Card
          key={state.at === "found" ? state.shown.url : state.at}
          state={state}
          answer={first}
          latest={latest}
          offered={offered}
          onPick={pick}
          limit={limit}
          s={s}
          onRetry={() => (asked.current ? window.dispatchEvent(new CustomEvent(WORKBENCH_ASK, { detail: asked.current })) : void start(text))}
          onAnother={() => {
            input.current?.focus();
            input.current?.select();
          }}
        />
      </div>
    </div>
  );
}

function JobChips({
  names,
  onPick,
  s,
}: {
  names: readonly string[];
  onPick: (job: string) => void;
  s: Record<string, string>;
}) {
  return (
    <div className={s.jobChips}>
      {names.map((name) => (
        <Link
          key={name}
          href={findJobPath(name)}
          prefetch={false}
          className={s.chip}
          onClick={(e) => {
            if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
            e.preventDefault();
            onPick(name);
          }}
        >
          {name}
        </Link>
      ))}
    </div>
  );
}

function tilt(e: PointerEvent<HTMLDivElement>) {
  if (e.pointerType !== "mouse" || !window.matchMedia("(hover: hover) and (min-width: 769px) and (prefers-reduced-motion: no-preference)").matches) return;
  const box = e.currentTarget.getBoundingClientRect();
  const x = (e.clientX - box.left) / box.width;
  const y = (e.clientY - box.top) / box.height;
  const set = (name: string, value: string) => e.currentTarget.style.setProperty(name, value);
  set("--rx", `${((0.5 - y) * 7).toFixed(2)}deg`);
  set("--ry", `${((x - 0.5) * 8).toFixed(2)}deg`);
  set("--mx", `${(x * 100).toFixed(1)}%`);
  set("--my", `${(y * 100).toFixed(1)}%`);
  e.currentTarget.dataset.tilt = "on";
}

function untilt(e: PointerEvent<HTMLDivElement>) {
  e.currentTarget.style.removeProperty("--rx");
  e.currentTarget.style.removeProperty("--ry");
  delete e.currentTarget.dataset.tilt;
}

function Card({
  state,
  answer,
  latest,
  offered,
  onPick,
  limit,
  s,
  onRetry,
  onAnother,
}: {
  state: State;
  answer: FirstAnswer | null;
  latest: LatestPurchase | null;
  offered: readonly string[];
  onPick: (job: string) => void;
  /** The limit chosen now. A result found under another one does not hand over a prompt with the old amount. */
  limit: string;
  s: Record<string, string>;
  onRetry: () => void;
  onAnother: () => void;
}) {
  const [open, setOpen] = useState(false);
  const opening = state.at === "idle" ? answer : null;
  const shown = state.at === "found" ? state.shown : (opening?.shown ?? null);
  const first = state.at === "idle" && !opening ? latest : null;
  const tone: GateTone = shown ? pillOf(shown.check) : first ? "DELIVERED" : "WAIT";
  const reason = shown && (tone === "ALLOW" || tone === "WARN" || tone === "BLOCK") ? shortReason(tone, shown.check.reasons) : null;
  const caption = first ? first.caption : state.at === "loading" || state.at === "message" ? state.text : opening ? opening.caption : shown && tone === "NONE" ? noVerdictLine(shown.check) : (FALLBACK[tone] ?? "");
  const price = first ? `${first.amount} ${first.asset}` : shown?.priceUsd != null ? formatPriceUsd(shown.priceUsd) : null;
  const subject = first ? `${first.host}${first.path === "/" ? "" : first.path}` : shown ? shown.url : "";
  // A pasted URL is checked without the limit. Only a search result, or a prompt with an amount in it, can be out of date.
  const usedLimit = state.at === "message" ? state.maxUsd : tone === "ALLOW" || shown?.searched ? shown?.maxUsd : undefined;
  const oldLimit = usedLimit && usedLimit !== limit ? usedLimit : null;
  const prompt = tone === "ALLOW" && shown?.maxUsd && !oldLimit ? buyPrompt({ url: shown.url, method: shown.method, maxUsd: shown.maxUsd }) : null;
  const record = shown ? recordHref(shown.check.record_url) : null;
  const sameHost = (shown?.check.not_in_catalog ? (shown.check.same_host_listings ?? []) : []).flatMap((row) => {
    const href = recordHref(row.record_url);
    return href && URL.canParse(row.url) ? [{ href, path: new URL(row.url).pathname, method: row.method ?? null }] : [];
  });

  return (
    <div className={s.result} data-tone={tone} onPointerMove={tilt} onPointerLeave={untilt}>
      <PaymentGate tone={tone} s={s} />
      <p className={`${s.gateLine} ${toneClass(tone, s)}`}>{caption}</p>
      {offered.length > 0 ? (
        <>
          <p className={s.offer}>These find one:</p>
          <JobChips names={offered} onPick={onPick} s={s} />
        </>
      ) : null}
      {first || shown ? (
        <div className={s.verdictRow}>
          <div className={`${s.stamp} ${toneClass(tone, s)}`}>
            <StampSeal tone={tone} s={s} />
            <span>
              <b>{tone === "NONE" ? (shown?.check.recommendation ? "No verdict" : "No record") : tone}</b>
              {price ? <small>{price}</small> : null}
            </span>
          </div>
          <div className={s.verdictText}>
            {reason ? <p className={s.reason}>{reason}</p> : null}
            <p className={s.subject}>
              <SplitUrl url={subject} s={s} />
            </p>
          </div>
        </div>
      ) : null}
      {sameHost.length > 0 ? (
        <>
          <p className={s.offer}>Listed at the same host:</p>
          <ul className={s.reasons}>
            {sameHost.map((row) => (
              <li key={row.href}>
                <Link href={row.href} prefetch={false}>
                  {row.method ? `${row.method} ` : ""}
                  {row.path}
                </Link>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      <div className={s.cardActions}>
        {oldLimit ? (
          <p>
            {state.at === "message" ? "Searched" : "Found"} with a max of ${oldLimit}. Press Find to use ${limit}.
          </p>
        ) : null}
        {tone === "ALLOW" ? (
          <>
            {prompt ? <CopyPromptButton key={prompt} text={prompt} label="Copy buy prompt" copiedLabel="Copied. Paste into your agent" className={s.btn} fallbackClassName={s.manualCopy} /> : null}
            <a href="#lp-connect" className={prompt ? s.btnQuiet : s.btn}>
              Connect to buy
            </a>
          </>
        ) : null}
        {tone === "WARN" ? (
          <button type="button" className={s.btn} onClick={() => setOpen(true)}>
            See why
          </button>
        ) : null}
        {tone === "BLOCK" || tone === "NONE" ? (
          <button type="button" className={s.btn} onClick={onAnother}>
            Find another seller
          </button>
        ) : null}
        {first?.txUrl ? (
          <a href={first.txUrl} rel="noopener" target="_blank" className={s.btn}>
            See the payment
          </a>
        ) : null}
        {state.at === "message" ? (
          state.href ? (
            <Link href={state.href} className={s.btn}>
              {state.link}
            </Link>
          ) : state.empty || NEEDS_EDIT.has(state.text) ? (
            <button type="button" className={s.btnQuiet} onClick={onAnother}>
              Change the job
            </button>
          ) : (
            <button type="button" className={s.btn} onClick={onRetry}>
              Try again
            </button>
          )
        ) : null}
      </div>
      <details className={s.cardFold} open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
        <summary>How your agent would buy this</summary>
        <div className={s.cardFoldBody}>
          {shown?.check.reasons?.length ? (
            <ul className={s.reasons}>
              {shown.check.reasons.map((x) => (
                <li key={x.code}>{x.code === "operator_blacklist" ? OWN_LIST_LINE : x.text}</li>
              ))}
            </ul>
          ) : null}
          <dl className={s.kv}>
            {LP_FLOW.map((f) => (
              <div key={f.label}>
                <dt>{f.label}</dt>
                <dd>{f.text}</dd>
              </div>
            ))}
          </dl>
          <p>
            {LP_FLOW_SCOPE}{" "}
            {record ? (
              <Link href={record} prefetch={false} className={s.bodyLink}>
                See the record
              </Link>
            ) : null}
          </p>
        </div>
      </details>
    </div>
  );
}
