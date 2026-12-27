"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { track } from "@/lib/analytics";
import { currentDeliveredRate } from "@/lib/find/current-delivered-rate";
import { NO_RECORD_NEXT, verdictNextStep } from "@/lib/decision/verdict-next-step";
import { HOME_PASTE_PLACEHOLDER } from "@/lib/site/paste-example-url";
import { VerdictCardView } from "@/components/site/verdict/VerdictCardView";
import { verdictCardDataFromCheck } from "@/lib/verdict/card-data";
import { checkApiUrl, type CheckJson } from "@/lib/verdict/fetch-check";

type CheckBody = {
  recommendation?: string | null;
  reason_codes?: string[];
  reasons?: Array<{ code: string; text: string }>;
  evidence_age?: {
    last_delivered_at?: string | null;
  } | null;
  delivery?: {
    paid_attempts?: number;
    delivered?: number;
    /** 2026-12-08.1: paid attempts whose result vet402 did not see (202 Accepted or no HTTP answer). Left out of the rate. */
    result_unseen?: number;
    window_days?: number;
    last_attempt_at?: string | null;
  };
  l1_purchases?: Array<{
    attempted_at?: string;
    network?: string;
    status?: string;
    tx_hash?: string | null;
    explorer_url?: string | null;
  }>;
  not_in_catalog?: boolean;
  record_url?: string;
  same_host_listings?: Array<{
    url: string;
    method?: string;
    record_url?: string;
    catalog_status?: string;
  }>;
};

type FindAlt = {
  url: string;
  seller_description?: string | null;
  delivered_30d: number;
  paid_attempts_30d: number;
  /** settled で 202 Accepted・HTTP なし（結果未確認）。率の分母から外す（find の rate_formula v1.1-wilson95）。 */
  result_unseen_30d?: number;
  last_paid_test_at?: string | null;
  price_usd?: number | null;
  record_url: string;
};

type FindBody = {
  alternatives?: FindAlt[];
};

function utcDay(iso: string): string {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return iso.slice(0, 10);
  return iso.slice(0, 10);
}

function hostPath(url: string): string {
  try {
    const u = new URL(url);
    return `${u.hostname}${u.pathname}${u.search}`;
  } catch {
    return url;
  }
}

function listingPath(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
}

function pathFilterTerms(raw: string): string[] {
  try {
    return new URL(raw).pathname.split("/").filter((p) => p.length >= 3);
  } catch {
    return [];
  }
}

function pathSegments(pathname: string): string[] {
  return pathname.split("/").filter(Boolean);
}

function filterAlternativesByPath(alts: FindAlt[], raw: string): FindAlt[] {
  const terms = pathFilterTerms(raw);
  if (terms.length === 0) return [];
  const termSet = new Set(terms.map((t) => t.toLowerCase()));
  return alts.filter((alt) => {
    try {
      const segments = pathSegments(new URL(alt.url).pathname.toLowerCase());
      return segments.some((seg) => termSet.has(seg));
    } catch {
      return false;
    }
  });
}

const DIAGNOSE_EXTRA_ENCODE = new Set(["!", "'", "(", ")", "*"]);

// The placeholder and the example are one listing, so what a visitor reads in the field is what the example checks.
const EXAMPLE_X402_URL = HOME_PASTE_PLACEHOLDER;
const PASTE_PLACEHOLDER = HOME_PASTE_PLACEHOLDER;
const HINT_ID = "lp-paste-hint";
/** The request never reached vet402 (offline, DNS, blocked). A server answer that is not ok keeps its own line. */
const CONNECTION_ERROR = "Couldn't reach vet402. Check your connection, then try again.";
/** 鍵なしの日の無料枠を使い切った（402 か 429 keyless_daily_limit）。数は src/lib/keyless-daily/config.ts の 1 か所だけに置く。 */
const DAILY_LIMIT_ERROR =
  "This network has used today's free checks. They come back at 00:00 UTC, and a free API key from /signup is not under this limit.";

function deliveredRate(alt: FindAlt): number | null {
  const judged = alt.paid_attempts_30d - Math.max(0, Math.min(alt.paid_attempts_30d, alt.result_unseen_30d ?? 0));
  if (judged <= 0) return null;
  return alt.delivered_30d / judged;
}

function filterAlternativesHigherDelivery(alts: FindAlt[], check: CheckBody): FindAlt[] {
  const currentRate = currentDeliveredRate(check);
  if (currentRate === null) return alts;
  return alts.filter((alt) => {
    const rate = deliveredRate(alt);
    return rate !== null && rate > currentRate;
  });
}

const RECORD_UPDATE_NOTE =
  "The record updates after each purchase. Open it to get an email when it changes.";

function encodeDiagnoseQueryComponent(raw: string): string {
  const enc = encodeURIComponent(fetchQueryUrl(raw));
  let out = "";
  for (const c of enc) {
    if (DIAGNOSE_EXTRA_ENCODE.has(c)) {
      out += `%${c.charCodeAt(0).toString(16).toUpperCase()}`;
    } else {
      out += c;
    }
  }
  return out;
}

function diagnoseCurlLine(raw: string): string {
  return `curl -s "https://vet402.com/api/v1/diagnose?url=${encodeDiagnoseQueryComponent(raw)}"`;
}

type PasteOutcome = "record" | "same_host" | "none";

export function recordedListingsLine(count: number): string {
  const noun = count === 1 ? "listing" : "listings";
  return `This host has ${count} recorded ${noun}.`;
}

function pasteOutcomeOf(check: CheckBody | null): PasteOutcome | null {
  if (!check) return null;
  if (!check.not_in_catalog) return "record";
  if ((check.same_host_listings?.length ?? 0) > 0) return "same_host";
  return "none";
}

export function formatPriceUsd(value: number): string {
  if (value >= 0.01) return `$${value.toFixed(2)}`;
  const sig2 = Number(value.toPrecision(2));
  return `$${String(sig2)}`;
}

function vet402RecordHref(url: string | undefined | null): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    if (u.protocol !== "https:" || u.hostname !== "vet402.com") return null;
    if (u.username !== "" || u.password !== "") return null;
    return u.href;
  } catch {
    return null;
  }
}

/** P2-4: a bare domain ("example.com/path") gets https:// before it is checked. A URL that names any scheme is left as typed. */
/**
 * 2026-12-08 監査 N-7: https:// を補うのは「空白が無く、ドット付きのホスト名で始まる」入力だけ。
 * それ以外（"not a url" など）はそのまま返し、new URL が落ちて画面内の例つき案内になる（サーバーへ送らない）。
 */
const BARE_HOST_START = /^[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?(?:\.[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?)+(?::\d{1,5})?(?:[/?#]|$)/u;

/** /watch へは host だけ渡す（貼られた URL の query に api_key などが入っていても、ページ URL や Referer に残さない）。 */
export function watchHrefFor(raw: string): string {
  try {
    return `/watch?host=${encodeURIComponent(new URL(raw).hostname)}`;
  } catch {
    return "/watch";
  }
}

/**
 * 2026-12-08 監査 r2 B−6: No record から「試験を頼む」へ。既存の無料の測り直しの受け口（waitlist の seller_retest、
 * /sellers/plan#free-remeasure）に host だけ渡す。新しい種類のメールは作らない（受け口はメールを送らない）。
 */
// utm_source=no-record: /sellers/plan の ReservationForm がページ URL の utm_source を waitlist の note に残すので
// （`host=…` の次の行に `utm_source=no-record`）、売り手本人の測り直しの依頼と見分けられる。
export const NO_RECORD_UTM_SOURCE = "no-record";

export function retestHrefFor(raw: string): string {
  try {
    return `/sellers/plan?host=${encodeURIComponent(new URL(raw).hostname)}&utm_source=${NO_RECORD_UTM_SOURCE}#free-remeasure`;
  } catch {
    return `/sellers/plan?utm_source=${NO_RECORD_UTM_SOURCE}#free-remeasure`;
  }
}

export function withHttpsScheme(raw: string): string {
  const v = raw.trim();
  if (v === "" || /^[a-z][a-z0-9+.-]*:\/\//i.test(v)) return v;
  if (/\s/.test(v) || !BARE_HOST_START.test(v)) return v;
  return `https://${v}`;
}

/** True when the try-job field should use GET /api/v1/check (https URL or bare host). */
export function isHttpsJobInput(raw: string): boolean {
  const trimmed = raw.trim();
  if (trimmed === "") return false;
  if (/\s/.test(trimmed)) return false;
  const v = withHttpsScheme(trimmed);
  try {
    return new URL(v).protocol === "https:";
  } catch {
    return BARE_HOST_START.test(v);
  }
}

function findQuerySuffix(maxUsdRaw: string): string {
  const m = maxUsdRaw.trim();
  if (m === "") return "";
  return `&call=plain_get&max_usd=${encodeURIComponent(m)}&pay_network=base&pay_asset=USDC`;
}

function fetchQueryUrl(raw: string): string {
  try {
    const u = new URL(raw);
    u.username = "";
    u.password = "";
    return u.href;
  } catch {
    return raw;
  }
}

function VerdictMark({ verdict, cls }: { verdict: string; cls: Record<string, string> }) {
  if (verdict === "ALLOW") {
    return <span className={cls.pasteVerdictMarkAllow} aria-hidden />;
  }
  if (verdict === "WARN") {
    return <span className={cls.pasteVerdictMarkWarn} aria-hidden />;
  }
  if (verdict === "NONE") {
    return <span className={cls.pasteVerdictMarkNone} aria-hidden />;
  }
  return (
    <span className={cls.pasteVerdictMarkBlock} aria-hidden>
      <span>×</span>
    </span>
  );
}

export function PasteCheck({
  cls: s,
  timeoutMs = 10_000,
  layout = "default",
  initialNeed = "",
  onActivity,
}: {
  cls: Record<string, string>;
  timeoutMs?: number;
  layout?: "default" | "tryJob";
  initialNeed?: string;
  onActivity?: () => void;
}) {
  const [url, setUrl] = useState(initialNeed);
  const [maxUsd, setMaxUsd] = useState("");
  const [phase, setPhase] = useState<"idle" | "loading" | "result">("idle");
  const [hint, setHint] = useState<string | null>(null);
  const [checkErr, setCheckErr] = useState<string | null>(null);
  const [check, setCheck] = useState<CheckBody | null>(null);
  const [findErr, setFindErr] = useState(false);
  const [alts, setAlts] = useState<FindAlt[] | null>(null);
  const [findSettled, setFindSettled] = useState(false);
  const [inputInvalid, setInputInvalid] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const [submittedUrl, setSubmittedUrl] = useState("");

  const runCheck = useCallback(
    async (raw: string) => {
      onActivity?.();
      const trimmed = raw.trim();
      if (layout === "tryJob" && !isHttpsJobInput(trimmed)) {
        if (trimmed.length < 3 || trimmed.length > 80) {
          setPhase("result");
          setInputInvalid(true);
          setHint("Enter 3 to 80 characters, or paste an https URL.");
          setCheck(null);
          setCheckErr(null);
          setAlts(null);
          setFindSettled(false);
          setFindErr(false);
          track("home_paste_invalid");
          track("home_result_state", { r: "invalid" });
          return;
        }
        abortRef.current?.abort();
        const ac = new AbortController();
        abortRef.current = ac;
        const timer = setTimeout(() => ac.abort(), timeoutMs);
        setSubmittedUrl(trimmed);
        setPhase("loading");
        setHint(null);
        setCheck(null);
        setCheckErr(null);
        setAlts(null);
        setFindSettled(false);
        setFindErr(false);
        track("home_paste_submit", { r: "internal" });
        const findUrl = `/api/v1/find?q=${encodeURIComponent(trimmed)}${findQuerySuffix(maxUsd)}`;
        try {
          const res = await fetch(findUrl, { signal: ac.signal });
          if (!res.ok) {
            setFindErr(true);
            setCheckErr("Try again shortly.");
            setPhase("result");
          } else {
            const body = (await res.json()) as FindBody;
            setAlts(body.alternatives ?? []);
            setPhase("result");
          }
          setFindSettled(true);
        } catch {
          if (!ac.signal.aborted) setCheckErr(CONNECTION_ERROR);
          setPhase("result");
          setFindSettled(true);
          setFindErr(true);
        }
        clearTimeout(timer);
        return;
      }

      const v = withHttpsScheme(raw);
      if (v !== raw) setUrl(v);
      let parsed: URL;
      try {
        parsed = new URL(v);
      } catch {
        setPhase("result");
        setInputInvalid(true);
        setHint(`Paste a full https URL, for example ${EXAMPLE_X402_URL}.`);
        setCheck(null);
        setCheckErr(null);
        setAlts(null);
        setFindSettled(false);
        setFindErr(false);
        track("home_paste_invalid");
        track("home_result_state", { r: "invalid" });
        return;
      }
      if (parsed.protocol !== "https:") {
        setPhase("result");
        setInputInvalid(true);
        setHint(`Paste a full https URL, for example ${EXAMPLE_X402_URL}.`);
        setCheck(null);
        setCheckErr(null);
        setAlts(null);
        setFindSettled(false);
        setFindErr(false);
        track("home_paste_invalid");
        track("home_result_state", { r: "invalid" });
        return;
      }

      setInputInvalid(false);
      track("home_paste_submit", { r: "internal" });

      abortRef.current?.abort();
      const ac = new AbortController();
      abortRef.current = ac;
      const timer = setTimeout(() => ac.abort(), timeoutMs);
      setSubmittedUrl(fetchQueryUrl(v));
      setPhase("loading");
      setHint(null);
      setCheck(null);
      setCheckErr(null);
      setAlts(null);
      setFindSettled(false);
      setFindErr(false);

      const enc = encodeURIComponent(fetchQueryUrl(v));
      const checkP = fetch(`/api/v1/check?url=${enc}`, { signal: ac.signal })
        .then(async (res) => {
          if (res.status === 400) return { err: "vet402 looks up https links. Paste one that starts with https://." as const, body: null };
          // 2026-12-14: 鍵なしの日の無料枠（IP ごと・UTC 日）は /check にも掛かる。レールがあれば 402、無ければ 429 keyless_daily_limit。
          if (res.status === 402 || (res.status === 429 && (await res.clone().json().catch(() => null))?.error === "keyless_daily_limit"))
            return { err: DAILY_LIMIT_ERROR, body: null };
          if (res.status === 429)
            return { err: "Too many checks from this network. Try again in a minute." as const, body: null };
          if (res.status === 503 || !res.ok)
            return { err: "Try again shortly." as const, body: null };
          return { err: null, body: (await res.json()) as CheckBody };
        })
        .catch(() => {
          if (ac.signal.aborted) {
            return {
              err: "The check took more than 10 seconds and was stopped. Try again." as const,
              body: null,
            };
          }
          return { err: CONNECTION_ERROR, body: null };
        })
        .then((checkOut) => {
          if (abortRef.current !== ac) return checkOut;
          setCheck(checkOut.body);
          setCheckErr(checkOut.err);
          setPhase("result");
          if (checkOut.err) {
            const kind =
              // 日の上限は今までどおり other に入る（site-events の kind は増やさない）。
              checkOut.err.includes("10 seconds") ? "timeout" : checkOut.err.includes("minute") ? "429" : "other";
            track("home_paste_error", { kind });
            track("home_result_state", { r: "error" });
          } else if (checkOut.body) {
            const outcomeState = pasteOutcomeOf(checkOut.body);
            if (outcomeState) track("home_result_state", { r: outcomeState });
            const v = checkOut.body.recommendation;
            if (v === "ALLOW" || v === "WARN" || v === "BLOCK") {
              track("home_verdict", { verdict: v });
            }
          }
          return checkOut;
        });

      const findP = fetch(`/api/v1/find?url=${enc}${findQuerySuffix(maxUsd)}`, { signal: ac.signal })
        .then(async (res) => {
          if (abortRef.current !== ac) return;
          if (!res.ok) {
            setFindErr(true);
            setFindSettled(true);
            return;
          }
          const body = (await res.json()) as FindBody;
          setAlts(body.alternatives ?? []);
          setFindSettled(true);
        })
        .catch(() => {
          if (abortRef.current !== ac) return;
          setFindErr(true);
          setFindSettled(true);
        });

      await Promise.all([checkP, findP]);
      clearTimeout(timer);
    },
    [timeoutMs, layout, maxUsd, onActivity],
  );

  const initialRan = useRef(false);
  useEffect(() => {
    if (initialRan.current || layout !== "tryJob" || initialNeed.trim().length < 3) return;
    initialRan.current = true;
    void runCheck(initialNeed);
  }, [initialNeed, layout, runCheck]);

  const onSubmit = useCallback(
    (e: React.FormEvent) => {
      e.preventDefault();
      // P2-1: no second check while one is running. aria-disabled, not disabled, so focus stays on the button (same rule as /signup).
      if (phase === "loading") return;
      void runCheck(url);
    },
    [runCheck, url, phase],
  );

  // U6: the example runs the check at once, so the first result shows without typing.
  const runExample = useCallback(() => {
    track("home_cta", { target: "try_example" });
    setUrl(EXAMPLE_X402_URL);
    void runCheck(EXAMPLE_X402_URL);
  }, [runCheck]);

  const verdict = check?.recommendation ?? null;
  const recordHref = check ? vet402RecordHref(check.record_url) : null;

  const sameHostListings =
    check?.not_in_catalog && (check.same_host_listings?.length ?? 0) > 0 ? check.same_host_listings! : null;

  const outcome: PasteOutcome | null =
    phase === "result" && !hint && !checkErr && check
      ? check.not_in_catalog
        ? sameHostListings
          ? "same_host"
          : "none"
        : "record"
      : null;

  const recordAlts =
    outcome === "record" && alts && check
      ? filterAlternativesHigherDelivery(alts, check).slice(0, 3)
      : [];
  const sameHostAlts =
    outcome === "same_host" && submittedUrl && alts ? filterAlternativesByPath(alts, submittedUrl).slice(0, 3) : [];
  const displayAlts = outcome === "same_host" ? sameHostAlts : recordAlts;

  const showRecordCard = outcome === "record";
  const showAlternatives =
    (outcome === "record" && verdict !== "ALLOW") ||
    (outcome === "same_host" && sameHostAlts.length > 0);

  const fillExample = () => {
    track("home_cta", { target: "try_example" });
    setUrl(EXAMPLE_X402_URL);
    setInputInvalid(false);
    setHint(null);
    setPhase("idle");
  };

  const retryCheck = () => {
    setCheckErr(null);
    setPhase("idle");
  };

  const tryJobForm = (
    <form className={s.pasteForm} action="/" method="get" onSubmit={onSubmit} noValidate>
      <label className={s.pasteLabel} htmlFor="lp-paste-url">
        What does your agent need?
      </label>
      <input
        id="lp-paste-url"
        name="q"
        className={s.pasteInput}
        type="search"
        inputMode="search"
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        placeholder="web search"
        minLength={3}
        maxLength={80}
        value={url}
        aria-invalid={inputInvalid ? true : undefined}
        aria-describedby={hint && inputInvalid ? HINT_ID : undefined}
        onChange={(ev) => {
          setUrl(ev.target.value);
          if (inputInvalid) setInputInvalid(false);
        }}
      />
      <label className={s.pasteLabel} htmlFor="lp-try-max-usd">
        Max price per call, USD
      </label>
      <input
        id="lp-try-max-usd"
        className={s.pasteInput}
        name="max_usd"
        inputMode="decimal"
        autoComplete="off"
        value={maxUsd}
        onChange={(ev) => setMaxUsd(ev.target.value)}
      />
      <button
        type="submit"
        className={`${s.btn} ${s.pasteGo}`}
        aria-busy={phase === "loading" ? true : undefined}
        aria-disabled={phase === "loading" ? true : undefined}
        data-testid="paste-submit"
      >
        {phase === "loading" ? "Finding\u2026" : "Find a seller"}
      </button>
    </form>
  );

  const defaultForm = (
    <form className={s.pasteForm} action="/check" method="get" onSubmit={onSubmit} noValidate>
        <label className={s.pasteLabel} htmlFor="lp-paste-url">
          Paste an x402 URL
        </label>
        <div className={s.pasteRow}>
          <input
            id="lp-paste-url"
            className={s.pasteInput}
            type="url"
            name="url"
            inputMode="url"
            required
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}

            placeholder={PASTE_PLACEHOLDER}
            value={url}
            aria-invalid={inputInvalid ? true : undefined}
            aria-describedby={hint && inputInvalid ? HINT_ID : undefined}
            onChange={(ev) => {
              setUrl(ev.target.value);
              if (inputInvalid) setInputInvalid(false);
            }}
          />
          <button
            type="submit"
            className={`${s.btn} ${s.pasteGo}`}
            aria-busy={phase === "loading" ? true : undefined}
            aria-disabled={phase === "loading" ? true : undefined}
            data-testid="paste-submit"
          >
            {phase === "loading" ? "Checking\u2026" : "Check"}
          </button>
        </div>
        <button type="button" className={`${s.inlineLink} ${s.pasteTry}`} onClick={runExample} data-testid="paste-try-example">
          Try an example
        </button>
      </form>
  );

  return (
    <div className={s.paste}>
      {layout === "tryJob" ? tryJobForm : defaultForm}

      {phase === "loading" ? (
        <div className={s.pasteLive} aria-live="polite">
          <p className="sr-only" data-testid="paste-live-loading">
            Checking
          </p>
        </div>
      ) : null}
      {phase === "result" && (
        <>
          <div className={s.pasteLive} aria-live="polite">
            {hint ? (
              <p id={HINT_ID} className={s.pasteHintId}>
                {hint}
              </p>
            ) : checkErr ? (
              <div className={s.pasteBlock}>
                <p className={s.pasteStatus}>{checkErr}</p>
                <button type="button" className={`${s.btn} ${s.pasteRetry}`} onClick={retryCheck}>
                  Try again
                </button>
              </div>
            ) : verdict && check && !check.not_in_catalog ? (
              <p className="sr-only" data-testid="paste-live-verdict">
                Verdict {verdict}
              </p>
            ) : outcome === "none" ? (
              <p className="sr-only" data-testid="paste-live-verdict">
                No record
              </p>
            ) : outcome === "same_host" && sameHostListings ? (
              <p className="sr-only" data-testid="paste-live-verdict">
                Host listings loaded.
              </p>
            ) : null}
          </div>
          <div className={`${s.pasteResult} ${s.pasteResultRise}`}>
            {layout === "tryJob" && phase === "result" && !check && !checkErr && !hint ? (
              <div className={s.pasteBlock} data-testid="paste-find-words">
                {(alts?.length ?? 0) === 0 ? (
                  <p className={s.pasteStatus}>No listing matched these words.</p>
                ) : (
                  <ul className={s.pasteAltList}>
                    {alts!.map((alt) => {
                      const altRecordHref = vet402RecordHref(alt.record_url);
                      return (
                        <li key={alt.url} className={s.pasteAlt}>
                          {altRecordHref ? (
                            <a href={altRecordHref} className={`${s.inlineLink} ${s.mono}`}>
                              {hostPath(alt.url)}
                            </a>
                          ) : (
                            <span className={s.mono}>{hostPath(alt.url)}</span>
                          )}
                          {typeof alt.price_usd === "number" ? (
                            <span className={s.pasteAltMeta}> · {formatPriceUsd(alt.price_usd)}</span>
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            ) : null}
            {phase === "result" && outcome === "same_host" && sameHostListings ? (
              <div className={s.pasteBlock} data-testid="paste-same-host">
                <p data-testid="paste-same-host-summary">
                  This host has{" "}
                  <span className={s.mono}>{sameHostListings.length}</span> recorded{" "}
                  {sameHostListings.length === 1 ? "listing" : "listings"}.
                </p>
                <ul className={s.pasteAltList}>
                  {sameHostListings.map((row) => {
                    const rowRecord = vet402RecordHref(row.record_url);
                    return (
                      <li key={row.url} className={s.pasteAlt}>
                        <span className={s.mono}>{listingPath(row.url)}</span>
                        {row.method ? <span className={s.pasteAltMeta}> · {row.method}</span> : null}
                        {rowRecord ? (
                          <>
                            {" "}
                            <a href={rowRecord} className={s.inlineLink}>
                              Record
                            </a>
                          </>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
                <p className={s.pasteBlock}>
                  Paste a full listing URL, for example{" "}
                  <button type="button" className={s.inlineLink} onClick={fillExample}>
                    {EXAMPLE_X402_URL}
                  </button>
                  , to see a verdict for one listing.
                </p>
                {(() => {
                  const headRecord = vet402RecordHref(sameHostListings[0]?.record_url);
                  return (
                    <p className={s.pasteBlock}>
                      The record updates after each purchase.{" "}
                      {headRecord ? (
                        <>
                          <a href={headRecord} className={s.inlineLink}>
                            Open it
                          </a>
                          {" "}
                          to get an email when it changes.
                        </>
                      ) : (
                        "Open it to get an email when it changes."
                      )}
                    </p>
                  );
                })()}
              </div>
            ) : phase === "result" && outcome === "none" ? (
              <div className={s.pasteBlock} data-testid="paste-none">
                <dl className={s.recordRows}>
                  <div className={s.pasteVerdict}>
                    <dt>Verdict</dt>
                    <dd>
                      <VerdictMark verdict="NONE" cls={s} />
                      No record
                    </dd>
                    <dd className={s.pasteNextStep}>{NO_RECORD_NEXT}</dd>
                  </div>
                </dl>
                <p className={s.pasteStatus}>vet402 has no purchase record for this URL.</p>
                <pre className={s.pasteCode}>
                  <code>{submittedUrl ? diagnoseCurlLine(submittedUrl) : diagnoseCurlLine(url.trim())}</code>
                </pre>
                <p className={s.pasteBlock}>diagnose reads the 402 now. It does not pay.</p>
                {/* 2026-12-08 監査 P1-9 / r2 B−6: 行き止まりにしない。試験の依頼は無料の測り直しの受け口（seller_retest）、
                    知らせは /watch（売り手の見張りが開いている時は登録の手順、閉じている時は需要を数える受け皿）。 */}
                <ul className={s.pasteBlock} data-testid="paste-none-next">
                  <li>
                    <Link
                      href={retestHrefFor(submittedUrl || url.trim())}
                      className="inline-flex min-h-11 items-center underline"
                      data-testid="paste-none-retest"
                    >
                      Ask vet402 to test this seller
                    </Link>{" "}
                    (free. Put the full URL in the note. vet402 reads each request and buys from the URL when it can pay
                    it.)
                  </li>
                  <li>
                    <Link
                      href={watchHrefFor(submittedUrl || url.trim())}
                      className="inline-flex min-h-11 items-center underline"
                      data-testid="paste-none-watch"
                      onClick={() => track("home_cta", { target: "watch_no_record" })}
                    >
                      Ask for an alert on this seller
                    </Link>
                  </li>
                </ul>
                <button type="button" className={s.btn} onClick={fillExample}>
                  Try the example URL
                </button>
              </div>
            ) : phase === "result" && showRecordCard && check ? (
              <VerdictCardView
                data={verdictCardDataFromCheck(check as CheckJson, submittedUrl, checkApiUrl(submittedUrl))}
                recordHref={recordHref}
                nextStep={verdict === "ALLOW" || verdict === "WARN" || verdict === "BLOCK" ? verdictNextStep(verdict) : null}
                onCopy={(tab) => {
                  track("home_snippet_copy", { r: "internal" });
                  track("home_cta", { target: tab === "mcp" ? "copy_mcp_prompt" : "copy_curl" });
                }}
                afterRows={recordHref ? <p className="mt-1 text-[0.8125rem] text-brand-lift">{RECORD_UPDATE_NOTE}</p> : null}
              />
            ) : null}

            {showAlternatives && (
              <>
                <h2 className={s.pasteAltHead}>Alternatives that delivered more often</h2>
                {findErr ? (
                  <p className={s.pasteBlock}>Alternatives could not be read just now.</p>
                ) : displayAlts.length > 0 ? (
                  <ul className={s.pasteAltList}>
                    {displayAlts.map((alt) => {
                      const altRecordHref = vet402RecordHref(alt.record_url);
                      return (
                        <li key={alt.url} className={s.pasteAlt}>
                          {altRecordHref ? (
                            <a href={altRecordHref} className={`${s.inlineLink} ${s.mono}`}>
                              {hostPath(alt.url)}
                            </a>
                          ) : (
                            <span className={s.mono}>{hostPath(alt.url)}</span>
                          )}
                          {alt.seller_description ? (
                            <p className={s.pasteAltDesc}>{alt.seller_description}</p>
                          ) : null}
                          <p className={s.pasteAltMeta}>
                            <span className={s.mono}>{alt.delivered_30d}</span> of{" "}
                            <span className={s.mono}>{alt.paid_attempts_30d}</span> delivered
                            {alt.result_unseen_30d ? ` (${alt.result_unseen_30d} result not seen, not counted)` : ""}
                            {alt.last_paid_test_at ? `, last paid test ${utcDay(alt.last_paid_test_at)}` : ""}
                            {alt.price_usd != null ? ` · ${formatPriceUsd(alt.price_usd)}` : ""}
                          </p>
                        </li>
                      );
                    })}
                  </ul>
                ) : findSettled && outcome === "record" ? (
                  <p className={s.pasteBlock}>
                    No listing for the same use passed the rule yet.{" "}
                    <Link href="/observatory/methodology#find-ranking" className={s.inlineLink}>
                      How alternatives are ranked
                    </Link>
                  </p>
                ) : null}

              </>
            )}
          </div>
        </>
      )}
    </div>
  );
}