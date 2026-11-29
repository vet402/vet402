import { createHash } from "node:crypto";
import { declaredRequestBodyFromDoc, declaredRequestUrlFromDoc } from "@/lib/observatory/declared-input-rules";
import type { StoredAnswer } from "@/lib/observatory/answer-check/types";

export type SentScalarsResult =
  | { ok: true; scalars: Record<string, string | number | boolean> }
  | { ok: false; reason: "sent_values_unverified" | "not_success_2xx" };

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function scalarsFromBody(bodyJson: string): Record<string, string | number | boolean> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(bodyJson);
  } catch {
    return {};
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
  const out: Record<string, string | number | boolean> = {};
  for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") out[k] = v;
  }
  return out;
}

function isSuccess2xx(httpStatus: number | null): boolean {
  return httpStatus !== null && httpStatus >= 200 && httpStatus <= 299 && httpStatus !== 202;
}

/** Reconstruct scalar inputs vet402 sent on the paid request (query + body declaration). */
export function sentScalarsOf(a: StoredAnswer): SentScalarsResult {
  if (!isSuccess2xx(a.httpStatus)) return { ok: false, reason: "not_success_2xx" };
  const sentScalars: Record<string, string | number | boolean> = {};
  if (a.requestQuery === "declared" && !a.resourceUrl) {
    return { ok: false, reason: "sent_values_unverified" };
  }
  if (a.requestQuery === "declared" && a.resourceUrl) {
    const { query, source } = declaredRequestUrlFromDoc({ resourceUrl: a.resourceUrl, document: a.challengeDocument });
    if (source !== "declared" || !query) return { ok: false, reason: "sent_values_unverified" };
    if (sha256(query) !== (a.requestQuerySha256 ?? "")) return { ok: false, reason: "sent_values_unverified" };
    for (const [k, v] of new URLSearchParams(query)) {
      const n = Number(v);
      sentScalars[k] = v !== "" && !Number.isNaN(n) && String(n) === v ? n : v;
    }
  }
  if (a.requestBody === "declared") {
    const { body, source } = declaredRequestBodyFromDoc(a.challengeDocument);
    if (source !== "declared") return { ok: false, reason: "sent_values_unverified" };
    if (sha256(body) !== (a.requestBodySha256 ?? "")) return { ok: false, reason: "sent_values_unverified" };
    Object.assign(sentScalars, scalarsFromBody(body));
  }
  return { ok: true, scalars: sentScalars };
}