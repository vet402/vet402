// 売り手の URL を 1 回だけ取り、402 を検査する。支払わない。署名しない。
import { getDb } from "@/lib/db/client";
import type { AddressResolver } from "@/lib/net/public-address";
import { defaultResolver } from "@/lib/net/public-address";
import { pinnedFetch } from "@/lib/net/pinned-fetch";
import { readBodyCapped } from "@/lib/net/read-capped";
import { safeFetch, UnsafeTargetError, type SafeFetchOptions } from "@/lib/net/safe-fetch";
import { resolve } from "@/lib/resolve/lookup";
import { challengeAccepts, challengeAcceptsForPay, headerChallenge, judgeChallenge, type DiagnoseBody, type DiagnoseCatalog, type JudgeInput } from "./judge";
import type { ParsedAccept } from "./parse";
import { parseChallengeText } from "./parse";
import { readReadiness, type Readiness } from "./readiness";

export const DIAGNOSE_BODY_CAP_BYTES = 64 * 1024;
export const DIAGNOSE_TIMEOUT_MS = 10_000;
export const DIAGNOSE_UA = "vet402-diagnose/1.0 (+https://vet402.com/docs/api)";

export type { DiagnoseBody, DiagnoseCatalog, JudgeInput, QuotedAccept, RecommendedAccept } from "./judge";
export { judgeChallenge } from "./judge";

type FetchImpl = NonNullable<SafeFetchOptions["fetchImpl"]>;

export type DiagnoseLiveInput = {
  url: string;
  method?: string;
  /** 払う網（CAIP-2）。 */
  network?: string;
  fetchImpl?: FetchImpl;
  resolve?: AddressResolver;
  now?: () => Date;
  dbPresent?: boolean;
  catalogLookup?: () => Promise<"absent" | "listed">;
  timeoutMs?: number;
};

export type DiagnoseLiveResult =
  | { ok: true; body: DiagnoseBody; challengeAccepts: ParsedAccept[]; payableAccepts: ParsedAccept[] }
  | { ok: false; status: 400; error: "unsafe_target" };

function methodOf(method: string | undefined): "GET" | "POST" {
  return method?.toUpperCase() === "POST" ? "POST" : "GET";
}

function checkUrl(url: string, method: "GET" | "POST"): string {
  return `https://vet402.com/api/v1/check?url=${encodeURIComponent(url)}&method=${method}`;
}

async function loadCatalog(input: DiagnoseLiveInput, method: "GET" | "POST"): Promise<DiagnoseCatalog | null> {
  if (input.catalogLookup) {
    const hit = await input.catalogLookup();
    return hit === "listed" ? { listed: true, check_url: checkUrl(input.url, method) } : { listed: false, check_url: null };
  }
  const present = input.dbPresent ?? getDb() !== null;
  if (!present) return null;
  try {
    const found = await resolve(input.url, { method });
    if (found.resource) return { listed: true, check_url: checkUrl(input.url, method) };
    return { listed: false, check_url: null };
  } catch {
    return null;
  }
}

export async function diagnoseLive(input: DiagnoseLiveInput): Promise<DiagnoseLiveResult> {
  const method = methodOf(input.method);
  const now = input.now ?? (() => new Date());
  const fetchImpl = input.fetchImpl ?? pinnedFetch;
  const resolveHost = input.resolve ?? defaultResolver;
  const timeoutMs = input.timeoutMs ?? DIAGNOSE_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const judgeBase = (): Omit<JudgeInput, "httpStatus" | "headers" | "bodyText" | "catalog" | "readiness"> => ({
    requestedUrl: input.url,
    method,
    now: now(),
    ...(input.network ? { network: input.network } : {}),
  });

  try {
    let response: Response;
    try {
      response = await safeFetch(
        input.url,
        {
          method,
          headers: {
            accept: "application/json",
            "user-agent": DIAGNOSE_UA,
            ...(method === "POST" ? { "content-type": "application/json" } : {}),
          },
          body: method === "POST" ? "{}" : undefined,
          signal: controller.signal,
        },
        { fetchImpl, resolve: resolveHost, httpsOnly: true },
      );
    } catch (error) {
      if (error instanceof UnsafeTargetError) return { ok: false, status: 400, error: "unsafe_target" };
      const catalog = await loadCatalog(input, method);
      return {
        ok: true,
        body: judgeChallenge({ ...judgeBase(), httpStatus: null, headers: new Headers(), bodyText: "", catalog }),
        challengeAccepts: [],
        payableAccepts: [],
      };
    }

    const bodyText = await readBodyCapped(response, DIAGNOSE_BODY_CAP_BYTES);
    const catalog = await loadCatalog(input, method);
    let readiness: Record<string, Readiness> | undefined;
    if (response.status === 402) {
      // 判定はヘッダの提示を使うことがあるので、受け取りの口座は本文とヘッダの両方の分を読む。
      const offers = [headerChallenge(response.headers).parsed, parseChallengeText(bodyText)].flatMap((c) => (c?.versionOk ? c.accepts : []));
      if (offers.length > 0) {
        try {
          readiness = await readReadiness({
            accepts: offers,
            fetchImpl,
            resolve: resolveHost,
            signal: controller.signal,
            maxBytes: DIAGNOSE_BODY_CAP_BYTES,
          });
        } catch {
          readiness = undefined;
        }
      }
    }
    const judged = {
      ...judgeBase(),
      httpStatus: response.status,
      headers: response.headers,
      bodyText,
      catalog,
      readiness,
      // 先頭の BOM（3 バイト）は文字列にする時に落ちる。
      bodyCut: Buffer.byteLength(bodyText) >= DIAGNOSE_BODY_CAP_BYTES - 3,
    };
    return {
      ok: true,
      body: judgeChallenge(judged),
      challengeAccepts: challengeAccepts(judged),
      payableAccepts: challengeAcceptsForPay(judged),
    };
  } finally {
    clearTimeout(timer);
  }
}
