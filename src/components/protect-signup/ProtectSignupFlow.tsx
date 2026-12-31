"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { buttonClass } from "@/components/ui/Button";
import { buildProtectOpenCommand } from "@/lib/protect-signup/command";
import { PROTECT_SELLER_CLI_PACKAGE_VERSION, PROTECT_SELLER_KEY_CHANGES_OPEN } from "@/lib/protect-signup/config";
import {
  PROTECT_SIGNUP_CLI_NOT_OPEN,
  PROTECT_SIGNUP_ERR_KEYS,
  PROTECT_SIGNUP_GENERIC_ERROR,
  PROTECT_SIGNUP_NOT_ON_REGISTRY,
  PROTECT_SIGNUP_OPEN_GUIDE,
  PROTECT_SIGNUP_READ_402_HINT,
  PROTECT_SIGNUP_PAY_TO_LINE,
  PROTECT_SIGNUP_PRICE_LINE,
  PROTECT_SIGNUP_SUCCESS_REGISTERED,
  PROTECT_SIGNUP_UPSTREAM_QUERY_LINE,
  protectSignupRotateRevokeLine,
} from "@/lib/protect-signup/copy";
import { parseProtectSignupApiResponse } from "@/lib/protect-signup/api-response";
import { originFromApiUrl } from "@/lib/protect-signup/origin";
import { buildProtectShopFileJson } from "@/lib/protect-signup/shop-json";
import {
  parseProtectShopPath,
  parseProtectShopPayTo,
  parseProtectShopRoute,
  PROTECT_SHOP_MAX_ROUTES,
  PROTECT_SHOP_PRICE_RANGE_MSG,
  suggestedProtectShopPath,
  type ProtectShopRouteInput,
} from "@/lib/protect-signup/shop-route";

type Registration = { registered: boolean; deliveryKey: string | null; declarationCount: number };

type DeclRow = {
  id: number;
  method: "GET" | "POST";
  path: string;
  keysRaw: string;
  priceUsd: string;
  upstreamUrl: string;
  requireRaw: string;
};

const READ_METHODS = ["GET", "POST"] as const;
const ROUTE_METHODS = ["GET", "POST"] as const;

const inputClass =
  "mt-1 w-full border border-brand-deep bg-white px-3 py-3 text-base text-brand-deep focus:outline-none focus:ring-2 focus:ring-brand-deep";

const selectClass = `${inputClass} min-h-11`;

function TextOnly({ value }: { value: string }) {
  return <span className="break-all font-mono text-sm">{value}</span>;
}

function rowToInput(row: DeclRow): Omit<ProtectShopRouteInput, "require"> & { require?: string[] } {
  const require =
    row.requireRaw
      .split(",")
      .map((k) => k.trim())
      .filter(Boolean);
  return {
    method: row.method,
    path: row.path,
    keys: row.keysRaw
      .split(",")
      .map((k) => k.trim())
      .filter(Boolean),
    priceUsd: row.priceUsd.trim(),
    upstreamUrl: row.upstreamUrl.trim(),
    ...(require.length > 0 ? { require } : {}),
  };
}

function pathFromApiUrl(url: string): string {
  try {
    const p = new URL(url).pathname;
    return p || "/";
  } catch {
    return "/";
  }
}

function registrationLine(reg: Registration): string {
  if (!reg.registered) return PROTECT_SIGNUP_NOT_ON_REGISTRY;
  return `Registered. Declarations on record: ${reg.declarationCount}.`;
}

export function ProtectSignupFlow({ initialApiUrl }: { initialApiUrl: string }) {
  const [apiUrl, setApiUrl] = useState(initialApiUrl);
  const [readMethod, setReadMethod] = useState<(typeof READ_METHODS)[number]>("GET");
  const [origin, setOrigin] = useState("");
  const [payTo, setPayTo] = useState("");
  const [registration, setRegistration] = useState<Registration | null>(null);
  const [readStatus, setReadStatus] = useState("");
  const [readError, setReadError] = useState("");
  const nextRowId = useRef(1);
  const apiUrlRef = useRef(apiUrl);
  useLayoutEffect(() => {
    apiUrlRef.current = apiUrl;
  }, [apiUrl]);
  const touchedRef = useRef<Set<number>>(new Set());
  const [rows, setRows] = useState<DeclRow[]>([
    { id: 0, method: "GET", path: "/", keysRaw: "", priceUsd: "0.75", upstreamUrl: "http://127.0.0.1:9000/", requireRaw: "" },
  ]);
  const [rowTouched, setRowTouched] = useState<Set<number>>(() => new Set());
  const [checkStatus, setCheckStatus] = useState("");
  const [checkError, setCheckError] = useState("");
  const [copyJsonError, setCopyJsonError] = useState("");
  const [copyCmdError, setCopyCmdError] = useState("");
  const [copyJsonLabel, setCopyJsonLabel] = useState("Copy JSON");
  const [copyCmdLabel, setCopyCmdLabel] = useState("Copy command");
  const [busyRead, setBusyRead] = useState(false);
  const [busyCheck, setBusyCheck] = useState(false);

  /* eslint-disable react-hooks/set-state-in-effect -- clearing stale read-402 state when apiUrl changes */
  useEffect(() => {
    setOrigin("");
    setRegistration(null);
    setReadStatus("");
    setCheckStatus("");
    setReadError("");
    setCheckError("");
  }, [apiUrl]);
  /* eslint-enable react-hooks/set-state-in-effect */

  const originFromUrl = useMemo(() => originFromApiUrl(apiUrl.trim()), [apiUrl]);
  const effectiveOrigin = originFromUrl || "";

  const payToError = useMemo(() => {
    if (!payTo.trim()) return "";
    return parseProtectShopPayTo(payTo).ok ? "" : "payTo must be a non-zero address with a correct checksum when mixed case.";
  }, [payTo]);

  const rowErrors = useMemo(() => {
    const out: Record<number, string> = {};
    const shopOrigin = effectiveOrigin || "https://shop.example";
    rows.forEach((row) => {
      const pathTrim = row.path.trim();
      if (!parseProtectShopPath(pathTrim)) {
        const suggested = suggestedProtectShopPath(pathTrim);
        out[row.id] =
          suggested && suggested !== pathTrim
            ? `Use path ${suggested} instead.`
            : "Fix method, path, keys, price, or upstream on this row.";
        return;
      }
      const parsed = parseProtectShopRoute(rowToInput(row), shopOrigin);
      if (!parsed.ok) {
        if (parsed.error === "keys") out[row.id] = PROTECT_SIGNUP_ERR_KEYS;
        else if (parsed.error === "duplicate_keys")
          out[row.id] = "This row repeats a key. Remove the repeated key.";
        else if (parsed.error === "price") out[row.id] = PROTECT_SHOP_PRICE_RANGE_MSG;
        else if (parsed.error === "upstream")
          out[row.id] =
            "Use an http or https upstream URL on a different host from the public shop. No query, fragment, username or password.";
        else out[row.id] = "Fix method, path, keys, price, or upstream on this row.";
      }
    });
    return out;
  }, [rows, effectiveOrigin]);

  const routesParsed = useMemo(() => {
    if (!effectiveOrigin) return null;
    const inputs = rows.map((r) => rowToInput(r));
    const seen = new Set<string>();
    for (const r of inputs) {
      const one = parseProtectShopRoute(r, effectiveOrigin);
      if (!one.ok) return null;
      const sig = `${one.value.method}\0${one.value.path}`;
      if (seen.has(sig)) return null;
      seen.add(sig);
    }
    const value: ProtectShopRouteInput[] = [];
    for (const r of inputs) {
      const one = parseProtectShopRoute(r, effectiveOrigin);
      if (!one.ok) return null;
      value.push(one.value);
    }
    return value;
  }, [rows, effectiveOrigin]);

  const duplicateSig = useMemo(() => {
    if (!effectiveOrigin) return "";
    const seen = new Set<string>();
    for (const row of rows) {
      const one = parseProtectShopRoute(rowToInput(row), effectiveOrigin);
      if (!one.ok) return "";
      const sig = `${one.value.method} ${one.value.path}`;
      if (seen.has(sig)) return sig;
      seen.add(sig);
    }
    return "";
  }, [rows, effectiveOrigin]);

  const shopHiddenReason = !effectiveOrigin
    ? "Enter an HTTPS API URL in step 1 to see shop.json."
    : !parseProtectShopPayTo(payTo).ok
      ? "Enter a valid payTo to see shop.json."
      : duplicateSig
        ? `Two rows use ${duplicateSig}. Change the method or path on one row.`
        : Object.keys(rowErrors).length > 0
          ? "Fix method, path, keys, price, or upstream on the rows in step 2 to see shop.json."
          : "Enter an HTTPS API URL and payTo to see shop.json.";

  const shopJson = useMemo(() => {
    if (!effectiveOrigin || !routesParsed || Object.keys(rowErrors).length > 0) return "";
    const pay = parseProtectShopPayTo(payTo);
    if (!pay.ok) return "";
    return buildProtectShopFileJson({ origin: effectiveOrigin, payTo: pay.value, routes: routesParsed });
  }, [effectiveOrigin, routesParsed, rowErrors, payTo]);

  const commandBuilt = useMemo(() => {
    if (!shopJson) return null;
    return buildProtectOpenCommand({ shopPath: "shop.json" });
  }, [shopJson]);

  const commandLine = commandBuilt?.ok ? commandBuilt.line : "";
  const cliOpen = PROTECT_SELLER_CLI_PACKAGE_VERSION !== null && PROTECT_SELLER_CLI_PACKAGE_VERSION !== "";

  const postJson = useCallback(async (path: string, body: unknown): Promise<{ ok: boolean; data: { message?: string; [key: string]: unknown } }> => {
    try {
      const res = await fetch(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      return await parseProtectSignupApiResponse(res);
    } catch {
      return { ok: false, data: { message: PROTECT_SIGNUP_GENERIC_ERROR } };
    }
  }, []);

  const applyReadResponse = (data: { origin?: unknown; registration?: unknown; read_402?: unknown }) => {
    const nextOrigin = typeof data.origin === "string" ? data.origin : "";
    if (nextOrigin) setOrigin(nextOrigin);
    if (data.registration && typeof data.registration === "object") {
      setRegistration(data.registration as Registration);
    }
    const read402 = data.read_402 === true;
    return { nextOrigin, read402 };
  };

  const onRead402 = async () => {
    setBusyRead(true);
    setReadError("");
    setReadStatus("");
    const sentUrl = apiUrl;
    try {
      const { ok, data } = await postJson("/api/v1/sellers/protect/read-402", { url: sentUrl, method: readMethod });
      if (apiUrlRef.current !== sentUrl) return;
      if (!ok) {
        setReadError(typeof data.message === "string" ? data.message : PROTECT_SIGNUP_GENERIC_ERROR);
        setOrigin("");
        setRegistration(null);
        setReadStatus("");
        return;
      }
      const { nextOrigin, read402 } = applyReadResponse(data as { origin?: unknown; registration?: unknown; read_402?: unknown });
      if (read402) {
        setReadStatus(`402 read from ${nextOrigin}.`);
        setRows((prev) =>
          prev.map((r, i) => {
            if (i !== 0 || touchedRef.current.has(r.id)) return r;
            return { ...r, method: readMethod, path: pathFromApiUrl(sentUrl) };
          }),
        );
      } else {
        setReadStatus(`Origin set to ${nextOrigin}. No 402 was read. Continue with step 2.`);
      }
    } finally {
      setBusyRead(false);
    }
  };

  const onCheckRegistration = async () => {
    setBusyCheck(true);
    setCheckError("");
    setCheckStatus("");
    const sentUrl = apiUrl;
    try {
      const { ok, data } = await postJson("/api/v1/sellers/protect/read-402", { url: sentUrl, method: readMethod });
      if (apiUrlRef.current !== sentUrl) return;
      if (!ok) {
        setCheckError(typeof data.message === "string" ? data.message : PROTECT_SIGNUP_GENERIC_ERROR);
        setOrigin("");
        setRegistration(null);
        setCheckStatus("");
        return;
      }
      applyReadResponse(data as { origin?: unknown; registration?: unknown; read_402?: unknown });
      const reg = data.registration as Registration;
      const line = registrationLine(reg);
      setCheckStatus(reg.registered ? `${line} ${PROTECT_SIGNUP_SUCCESS_REGISTERED}` : line);
    } finally {
      setBusyCheck(false);
    }
  };

  const copyJson = async () => {
    if (!shopJson) return;
    setCopyJsonError("");
    try {
      await navigator.clipboard.writeText(shopJson.trimEnd());
      setCopyJsonLabel("Copied");
      window.setTimeout(() => setCopyJsonLabel("Copy JSON"), 2000);
    } catch {
      setCopyJsonError("Copy failed.");
    }
  };

  const copyCommand = async () => {
    if (!commandLine) return;
    setCopyCmdError("");
    try {
      await navigator.clipboard.writeText(commandLine);
      setCopyCmdLabel("Copied");
      window.setTimeout(() => setCopyCmdLabel("Copy command"), 2000);
    } catch {
      setCopyCmdError("Copy failed.");
    }
  };

  const touchRow = (id: number) => {
    touchedRef.current.add(id);
    setRowTouched(new Set(touchedRef.current));
  };

  return (
    <div className="mt-8 space-y-8">
      <section className="border border-brand-deep px-4 py-4">
        <h2 className="text-lg font-semibold text-brand-deep">1. Your API</h2>
        <label className="mt-3 block text-sm text-brand-deep">
          API URL
          <input
            className={inputClass}
            name="api-url"
            value={apiUrl}
            onChange={(e) => setApiUrl(e.target.value)}
            autoComplete="off"
            spellCheck={false}
          />
        </label>
        <label className="mt-3 block text-sm text-brand-deep">
          Method
          <select
            className={selectClass}
            value={readMethod}
            onChange={(e) => setReadMethod(e.target.value as (typeof READ_METHODS)[number])}
          >
            {READ_METHODS.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
        </label>
        <p className="mt-2 text-sm text-brand-deep">{PROTECT_SIGNUP_READ_402_HINT}</p>
        <button
          type="button"
          className={buttonClass({ className: "mt-4 min-h-11 min-w-11" })}
          disabled={busyRead || !apiUrl.trim()}
          onClick={onRead402}
        >
          {busyRead ? "Reading…" : "Read my 402"}
        </button>
        {originFromUrl && !origin ? (
          <p className="doc-p mt-3 text-sm">
            Public shop origin from this URL: <TextOnly value={originFromUrl} />
          </p>
        ) : null}
        {readError ? (
          <p className="mt-2 text-sm font-semibold text-brand-deep" role="alert">
            {readError}
          </p>
        ) : null}
        {readStatus ? (
          <div className="doc-p mt-3 space-y-1">
            <p>{readStatus}</p>
            {registration ? <p>{registrationLine(registration)}</p> : null}
          </div>
        ) : null}
      </section>

      <section className="border border-brand-deep px-4 py-4">
        <h2 className="text-lg font-semibold text-brand-deep">2. What you sell</h2>
        <label className="mt-3 block text-sm text-brand-deep">
          payTo (USDC on Base)
          <input
            className={inputClass}
            value={payTo}
            onChange={(e) => setPayTo(e.target.value)}
            placeholder="0x…"
            autoComplete="off"
            spellCheck={false}
          />
        </label>
        <p className="mt-1 text-sm text-brand-deep">{PROTECT_SIGNUP_PAY_TO_LINE}</p>
        {payToError ? (
          <p className="mt-2 text-sm font-semibold text-brand-deep" role="alert">
            {payToError}
          </p>
        ) : null}
        {rows.map((row, idx) => (
          <div key={row.id} className={idx === 0 ? "mt-3" : "mt-4 border-t border-brand-deep pt-4"}>
            <label className="block text-sm">
              Method
              <select
                className={selectClass}
                value={row.method}
                onChange={(e) => {
                  touchRow(row.id);
                  setRows((prev) =>
                    prev.map((r) => (r.id === row.id ? { ...r, method: e.target.value as "GET" | "POST" } : r)),
                  );
                }}
              >
                {ROUTE_METHODS.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            </label>
            <label className="mt-3 block text-sm">
              Path
              <input
                className={inputClass}
                value={row.path}
                onChange={(e) => {
                  touchRow(row.id);
                  setRows((prev) => prev.map((r) => (r.id === row.id ? { ...r, path: e.target.value } : r)));
                }}
                autoComplete="off"
                spellCheck={false}
              />
            </label>
            <label className="mt-3 block text-sm">
              Keys
              <input
                className={inputClass}
                value={row.keysRaw}
                onChange={(e) => {
                  touchRow(row.id);
                  setRows((prev) => prev.map((r) => (r.id === row.id ? { ...r, keysRaw: e.target.value } : r)));
                }}
                placeholder="city, units"
                autoComplete="off"
                spellCheck={false}
              />
            </label>
            <label className="mt-3 block text-sm">
              Price (USD per call)
              <input
                className={inputClass}
                value={row.priceUsd}
                onChange={(e) => {
                  touchRow(row.id);
                  setRows((prev) => prev.map((r) => (r.id === row.id ? { ...r, priceUsd: e.target.value } : r)));
                }}
                inputMode="decimal"
                autoComplete="off"
                spellCheck={false}
              />
            </label>
            <p className="mt-1 text-sm text-brand-deep">{PROTECT_SIGNUP_PRICE_LINE}</p>
            <label className="mt-3 block text-sm">
              Inner server URL (upstream)
              <input
                className={inputClass}
                value={row.upstreamUrl}
                onChange={(e) => {
                  touchRow(row.id);
                  setRows((prev) => prev.map((r) => (r.id === row.id ? { ...r, upstreamUrl: e.target.value } : r)));
                }}
                placeholder="http://127.0.0.1:9000/report"
                autoComplete="off"
                spellCheck={false}
              />
            </label>
            <p className="mt-1 text-sm text-brand-deep">{PROTECT_SIGNUP_UPSTREAM_QUERY_LINE}</p>
            <label className="mt-3 block text-sm">
              Require in buyer request (optional)
              <input
                className={inputClass}
                value={row.requireRaw}
                onChange={(e) => {
                  touchRow(row.id);
                  setRows((prev) => prev.map((r) => (r.id === row.id ? { ...r, requireRaw: e.target.value } : r)));
                }}
                placeholder="city"
                autoComplete="off"
                spellCheck={false}
              />
            </label>
            {rowErrors[row.id] && rowTouched.has(row.id) ? (
              <p className="mt-2 text-sm font-semibold text-brand-deep" role="alert">
                {rowErrors[row.id]}
              </p>
            ) : null}
            {rows.length > 1 ? (
              <button
                type="button"
                className={buttonClass({ variant: "secondary", className: "mt-3 min-h-11" })}
                onClick={() => setRows((prev) => prev.filter((r) => r.id !== row.id))}
              >
                Remove
              </button>
            ) : null}
          </div>
        ))}
        {duplicateSig ? (
          <p className="mt-2 text-sm font-semibold text-brand-deep" role="alert">
            {`Two rows use ${duplicateSig}. Change the method or path on one row.`}
          </p>
        ) : null}
        {rows.length < PROTECT_SHOP_MAX_ROUTES ? (
          <button
            type="button"
            className={buttonClass({ variant: "secondary", className: "mt-4 min-h-11" })}
            onClick={() => {
              const id = nextRowId.current++;
              setRows((prev) => [
                ...prev,
                { id, method: "GET", path: "/", keysRaw: "", priceUsd: "0.75", upstreamUrl: "http://127.0.0.1:9000/", requireRaw: "" },
              ]);
            }}
          >
            Add another route
          </button>
        ) : null}
      </section>

      <section className="border border-brand-deep px-4 py-4">
        <h2 className="text-lg font-semibold text-brand-deep">3. shop.json and command</h2>
        {!cliOpen ? (
          <p className="doc-p mt-3">{PROTECT_SIGNUP_CLI_NOT_OPEN}</p>
        ) : (
          <>
            {shopJson ? (
              <pre className="doc-p mt-3 max-w-full overflow-x-auto whitespace-pre-wrap break-all font-mono text-sm">{shopJson.trimEnd()}</pre>
            ) : (
              <p className="doc-p mt-3">{shopHiddenReason}</p>
            )}
            <button
              type="button"
              className={buttonClass({ variant: "secondary", className: "mt-4 min-h-11 min-w-11" })}
              disabled={!shopJson}
              onClick={copyJson}
            >
              {copyJsonLabel}
            </button>
            {copyJsonError ? (
              <p className="mt-2 text-sm font-semibold text-brand-deep" role="alert">
                {copyJsonError}
              </p>
            ) : null}
            {commandLine ? (
              <p className="doc-p mt-4 font-mono text-sm break-all">
                <TextOnly value={commandLine} />
              </p>
            ) : null}
            <button
              type="button"
              className={buttonClass({ variant: "secondary", className: "mt-4 min-h-11 min-w-11" })}
              disabled={!commandLine}
              onClick={copyCommand}
            >
              {copyCmdLabel}
            </button>
            {copyCmdError ? (
              <p className="mt-2 text-sm font-semibold text-brand-deep" role="alert">
                {copyCmdError}
              </p>
            ) : null}
            {shopJson && commandLine ? (
              <ol className="doc-p mt-4 list-decimal space-y-2 pl-5 text-sm">
                {PROTECT_SIGNUP_OPEN_GUIDE.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ol>
            ) : null}
          </>
        )}
        <button
          type="button"
          className={buttonClass({ className: "mt-4 min-h-11" })}
          disabled={busyCheck || !apiUrl.trim()}
          onClick={onCheckRegistration}
        >
          {busyCheck ? "Reading…" : "Check my registration"}
        </button>
        {checkError ? (
          <p className="mt-2 text-sm font-semibold text-brand-deep" role="alert">
            {checkError}
          </p>
        ) : null}
        {checkStatus ? (
          <p className="doc-p mt-3 text-sm" role="status">
            {checkStatus}
          </p>
        ) : null}
        <p className="doc-p mt-3 text-sm">{protectSignupRotateRevokeLine(PROTECT_SELLER_KEY_CHANGES_OPEN)}</p>
      </section>
    </div>
  );
}
