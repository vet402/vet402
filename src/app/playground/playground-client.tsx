"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { loadPlaygroundCatalog, type PlaygroundCatalogLoad } from "./load-catalog";
import { playgroundProbeEndpointId } from "./probe-endpoint";

/**
 * /playground の対話部（Phase 0.1）。候補は Run を押したあと server action で読む。
 * 判定の語彙は観測所と同じ閉集合（pass / fail / unverified）で、
 * 評価語・合成スコアは出さない（法務ゲート・design §11 と同じ規律）。
 */

export type PlaygroundCandidate = {
  id: string;
  resourceKey: string;
  network: string | null;
  method: string | null;
};

type ProbeView = {
  method: string;
  verdict: "pass" | "fail" | "unverified";
  httpStatus: number | null;
  has402Challenge: boolean | null;
  acceptsValid: boolean | null;
  priceConsistent: boolean | null;
  metadataConsistent: boolean | null;
  latencyMs: number | null;
  failReason: string | null;
};

type DemoResponse =
  | { ok: true; endpoint: { id: string; resourceKey: string }; probe: ProbeView }
  | { error: string };

function Cell({ value }: { value: boolean | null }) {
  if (value === null) return <span className="text-brand-lift">not checkable</span>;
  return value ? <span className="text-brand-deep">yes</span> : <span className="font-semibold text-brand-deep">no</span>;
}

export default function PlaygroundClient() {
  const [candidates, setCandidates] = useState<PlaygroundCandidate[]>([]);
  const [coverage, setCoverage] = useState<PlaygroundCatalogLoad["coverage"]>(null);
  const [selected, setSelected] = useState<string>("");
  const [catalogPhase, setCatalogPhase] = useState<"idle" | "loading" | "ready" | "error">("loading");
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [state, setState] = useState<
    | { phase: "idle" }
    | { phase: "running" }
    | { phase: "done"; result: DemoResponse; elapsedMs: number }
    | { phase: "error"; message: string }
  >({ phase: "idle" });

  const chosen = candidates.find((c) => c.id === selected) ?? null;

  const applyCatalogLoad = useCallback((loaded: PlaygroundCatalogLoad | null) => {
    if (!loaded) {
      setCatalogPhase("error");
      setCatalogError("Could not load the catalog. Retry.");
      return null;
    }
    setCandidates(loaded.candidates);
    setCoverage(loaded.coverage);
    const first = loaded.candidates[0]?.id ?? "";
    setSelected((prev) => prev || first);
    if (loaded.candidates.length === 0) {
      setCatalogPhase("error");
      setCatalogError("The catalog reader is not reachable right now. The full register is at /observatory.");
      return null;
    }
    setCatalogPhase("ready");
    setCatalogError(null);
    return loaded;
  }, []);

  const loadCatalog = useCallback(async () => {
    setCatalogPhase("loading");
    setCatalogError(null);
    try {
      const loaded = await loadPlaygroundCatalog();
      return applyCatalogLoad(loaded);
    } catch {
      return applyCatalogLoad(null);
    }
  }, [applyCatalogLoad]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const loaded = await loadPlaygroundCatalog();
        if (!cancelled) applyCatalogLoad(loaded);
      } catch {
        if (!cancelled) applyCatalogLoad(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [applyCatalogLoad]);

  async function runProbe() {
    setState({ phase: "running" });
    const loaded =
      catalogPhase === "ready" && candidates.length > 0 ? { candidates, coverage } : await loadCatalog();
    if (!loaded) {
      setState({ phase: "error", message: catalogError ?? "Could not load the catalog. Retry." });
      return;
    }
    const endpointId = playgroundProbeEndpointId(true, selected, candidates, loaded.candidates);
    if (!endpointId) {
      setState({ phase: "error", message: "Pick an endpoint from the catalog." });
      return;
    }
    const started = Date.now();
    try {
      const res = await fetch("/api/v1/demo/verify", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ endpointId }),
      });
      if (res.status === 429) {
        setState({ phase: "error", message: "Rate limited (the demo allows 5 live probes per minute per caller). Wait a moment and retry." });
        return;
      }
      const body = (await res.json()) as DemoResponse;
      setState({ phase: "done", result: body, elapsedMs: Date.now() - started });
    } catch {
      setState({ phase: "error", message: "The demo endpoint did not answer. Reload and retry." });
    }
  }

  return (
    <div className="mt-8">
      <p className="doc-caption">1. Pick a listed endpoint</p>
      <p className="doc-note mt-2 max-w-[62ch]">
        The catalog loads when you open this page. Probing reads the payment wall only. It does not pay anyone.
      </p>
      {catalogPhase === "loading" ? (
        <p className="mt-3 text-brand" aria-live="polite">
          Loading the catalog…
        </p>
      ) : null}
      {catalogPhase === "error" && catalogError ? (
        <p className="mt-3 font-semibold text-brand-deep" aria-live="polite">
          {catalogError}{" "}
          <button type="button" className="underline" onClick={() => void loadCatalog()}>
            Retry
          </button>
        </p>
      ) : null}
      <div className="mt-3 flex flex-col gap-3 sm:flex-row sm:items-end">
        <label className="block min-w-0 flex-1 text-[0.8125rem]">
          <span className="doc-caption block">Endpoint (from the live catalog)</span>
          <select

            className="doc-input mt-1 w-full"
            value={selected}
            disabled={candidates.length === 0}
            onChange={(e) => {
              setSelected(e.target.value);
              setState({ phase: "idle" });
            }}
          >
            {candidates.length === 0 ? (
              <option value="">Loading catalog…</option>
            ) : (
              candidates.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.resourceKey}
                  {c.network ? ` · ${c.network}` : ""}
                </option>
              ))
            )}
          </select>
        </label>
        <button
          type="button"
          onClick={() => void runProbe()}
          disabled={state.phase === "running" || catalogPhase !== "ready"}
          className="doc-input shrink-0 cursor-pointer font-semibold disabled:cursor-wait disabled:opacity-60"
        >
          {state.phase === "running" ? "Probing…" : "Probe this payment wall (L0, no payment)"}
        </button>
      </div>

      {coverage && coverage.pct !== null ? (
        <p className="doc-p mt-6 max-w-[62ch] text-brand-lift">
          {coverage.measuredLast7d.toLocaleString()} of {coverage.activeEndpoints.toLocaleString()} active records (
          {coverage.pct}% of active records) carry an L0 measurement from the last 7 days (catalog read{" "}
          {coverage.readAt.slice(0, 10)}).
        </p>
      ) : null}

      <p className="doc-caption mt-8">2. Read the measurement</p>
      {state.phase === "idle" && (
        <p className="mt-3 max-w-[62ch] text-brand">
          Each probe sends a live HTTP request to the payment wall. No payment is attached.
        </p>
      )}
      {state.phase === "running" && (
        <p className="mt-3 text-brand" aria-live="polite">
          Approaching the payment wall. The request uses the HTTP method the listing declares when that method is GET, POST, HEAD, or DELETE, and GET when the listing declares no method or a method outside that set.
        </p>
      )}
      {state.phase === "error" && (
        <p className="mt-3 font-semibold text-brand-deep" aria-live="polite">
          {state.message}
        </p>
      )}
      {state.phase === "done" && "error" in state.result && (
        <p className="mt-3 font-semibold text-brand-deep" aria-live="polite">
          {state.result.error === "endpoint_inactive"
            ? "This endpoint left the catalog since the page loaded. Pick another."
            : "The demo could not run for this endpoint. Pick another."}
        </p>
      )}
      {state.phase === "done" && "ok" in state.result && (
        <div className="mt-3" aria-live="polite">
          <table className="w-full max-w-[62ch] border-t border-brand-deep text-[0.8125rem]">
            <tbody>
              <tr className="border-b border-brand-lift/40">
                <td className="py-1.5 pr-4 text-brand-lift">Verdict (L0)</td>
                <td className="py-1.5 font-semibold text-brand-deep">{state.result.probe.verdict}</td>
              </tr>
              <tr className="border-b border-brand-lift/40">
                <td className="py-1.5 pr-4 text-brand-lift">HTTP status</td>
                <td className="py-1.5 text-brand">{state.result.probe.httpStatus ?? "n/a"}</td>
              </tr>
              <tr className="border-b border-brand-lift/40">
                <td className="py-1.5 pr-4 text-brand-lift">Answered a 402 challenge</td>
                <td className="py-1.5"><Cell value={state.result.probe.has402Challenge} /></td>
              </tr>
              <tr className="border-b border-brand-lift/40">
                <td className="py-1.5 pr-4 text-brand-lift">Challenge accepts[] well-formed</td>
                <td className="py-1.5"><Cell value={state.result.probe.acceptsValid} /></td>
              </tr>
              <tr className="border-b border-brand-lift/40">
                <td className="py-1.5 pr-4 text-brand-lift">Price matches catalog</td>
                <td className="py-1.5"><Cell value={state.result.probe.priceConsistent} /></td>
              </tr>
              <tr className="border-b border-brand-lift/40">
                <td className="py-1.5 pr-4 text-brand-lift">payTo / network match catalog</td>
                <td className="py-1.5"><Cell value={state.result.probe.metadataConsistent} /></td>
              </tr>
              <tr className="border-b border-brand-lift/40">
                <td className="py-1.5 pr-4 text-brand-lift">Latency</td>
                <td className="py-1.5 text-brand">
                  {state.result.probe.latencyMs !== null ? `${state.result.probe.latencyMs} ms` : "n/a"}
                </td>
              </tr>
              {state.result.probe.failReason && (
                <tr className="border-b border-brand-lift/40">
                  <td className="py-1.5 pr-4 text-brand-lift">Reason</td>
                  <td className="py-1.5 text-brand">
                    <code>{state.result.probe.failReason}</code>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
          <p className="mt-2 max-w-[62ch] text-[0.8125rem] text-brand-lift">
            Measured in {(state.elapsedMs / 1000).toFixed(1)}s against the live endpoint.{" "}
            unverified means vet402 does not have grounds to publish either pass or fail yet. It is not a failure and is never counted as one: it is an entry not yet reached by the rolling schedule, an entry whose failing probe has not met the publication gate, an entry recorded as path_template, or the remainder after the three above. The remainder includes a latest reason of rate_limited, tls, request_shape, or unsafe_target. It also includes a latest reason of method_undeclared, for which no request was sent before 2026-09-02, and body_over_cap, for which a 402 came back and the body was not read to the end. A listing that declares no HTTP method, or a method other than GET, POST, HEAD, or DELETE, is measured with GET, and two consecutive failures of that probe can be published as fail. This demo is not written into the public register.
          </p>
        </div>
      )}

      <p className="doc-caption mt-8">3. The evidence trail</p>
      <p className="mt-3 max-w-[62ch] text-brand">
        L0 is the free layer: the 402 challenge itself is the observable. The layer above it,
        L1, is a <strong>real purchase</strong>: vet402 pays the listed price with its own funds
        and records whether the payment settles, receipt by receipt, transaction hash included.
        {chosen ? (
          <>
            {" "}Every receipt for this endpoint:{" "}
            <Link prefetch={false} href={`/observatory/e/${chosen.id}`} className="underline">
              {chosen.resourceKey}
            </Link>
            .
          </>
        ) : null}{" "}
        The downstream decision surface reads the same ledger:
      </p>
      {chosen && (
        <p className="mt-3">
          {/* eslint-disable-next-line @next/next/no-img-element -- live SVG badge, same-origin */}
          <img
            src={`/api/badge/endpoint/${chosen.id}.svg`}
            alt={`Live receipt badge for ${chosen.resourceKey} (states are defined by measured settle-through, not opinion)`}
            className="h-6"
          />
        </p>
      )}
    </div>
  );
}