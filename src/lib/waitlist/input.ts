// Waitlist input for POST /api/v1/waitlist.
// host is optional. It is packed onto the first line of note (`host=<hostname>`)
// so a count can group by listing without a new column. Production SQL is unchanged.
// 2026-12-07: utm_source is optional too. It is packed on the line after host (or first when there is no host)
// as `utm_source=<tag>`, so a count can group by where the sign-up came from (e.g. elizaos-plugin).
// Only [A-Za-z0-9_-]{1,64} is kept. Anything else is dropped, never rejected. No IP, no raw URL.

import { parseSellerHostParam } from "@/lib/sellers/host";
import { cleanUtmSource } from "@/lib/waitlist/utm";

export { cleanUtmSource };

export const WAITLIST_INTERESTS = [
  "premium_data",
  "design_partner",
  "other",
  "seller_plan",
  "risk_data",
  "seller_retest",
  // 2026-12-05 H-WATCH-CTA: a buyer asks to be told when a seller's delivery record changes. Alerts by URL or host
  // do not exist yet. The row measures demand before vet402 builds them.
  "seller_watch",
] as const;

export type WaitlistInterest = (typeof WAITLIST_INTERESTS)[number];

const INTERESTS = new Set<string>(WAITLIST_INTERESTS);
const NOTE_LIMIT = 500;

export function isWaitlistInterest(value: string): value is WaitlistInterest {
  return INTERESTS.has(value);
}

/** Missing, null, or blank host is omitted. Anything else must be a listing hostname. */
export function readWaitlistHost(
  body: Record<string, unknown>,
): { ok: true; host: string | null } | { ok: false } {
  if (!Object.prototype.hasOwnProperty.call(body, "host") || body.host === null || body.host === undefined) {
    return { ok: true, host: null };
  }
  if (typeof body.host !== "string") return { ok: false };
  if (body.host.trim() === "") return { ok: true, host: null };
  const host = parseSellerHostParam(body.host);
  if (!host) return { ok: false };
  return { ok: true, host };
}

export function reservationHostFromQuery(raw: string | string[] | undefined): string {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (!value) return "";
  return parseSellerHostParam(value) ?? "";
}

/**
 * Header lines first (`host=<hostname>`, then `utm_source=<tag>`, each only when present), then the free-text note.
 * The whole note stays within 500 characters. The header always fits (host ≤ 253, tag ≤ 64), so the free text is cut.
 */
export function packWaitlistNote(
  host: string | null,
  userNote: string | null,
  utmSource: string | null = null,
): string | null {
  // Free text that starts like a header line would be read back as one. Quote it so it stays free text.
  const raw = userNote ?? "";
  const body = (/^(host|utm_source)=/.test(raw) ? `> ${raw}` : raw).slice(0, NOTE_LIMIT);
  const tag = cleanUtmSource(utmSource);
  const header: string[] = [];
  if (host) header.push(`host=${host}`);
  if (tag) header.push(`utm_source=${tag}`);
  if (header.length === 0) return body.length > 0 ? body : null;
  const head = header.join("\n");
  const room = NOTE_LIMIT - head.length - 1;
  const rest = room > 0 ? body.slice(0, room) : "";
  if (rest.length === 0) return head.slice(0, NOTE_LIMIT);
  return `${head}\n${rest}`.slice(0, NOTE_LIMIT);
}

export function hostFromWaitlistNote(note: string | null): string | null {
  if (!note) return null;
  const line = note.split("\n", 1)[0] ?? "";
  const match = /^host=(.+)$/.exec(line);
  if (!match?.[1]) return null;
  return parseSellerHostParam(match[1]);
}

/** utm_source from the header: line 1, or line 2 when line 1 is `host=`. */
export function utmSourceFromWaitlistNote(note: string | null): string | null {
  if (!note) return null;
  const lines = note.split("\n", 2);
  const line = /^host=/.test(lines[0] ?? "") ? (lines[1] ?? "") : (lines[0] ?? "");
  const match = /^utm_source=(.+)$/.exec(line);
  if (!match?.[1]) return null;
  return cleanUtmSource(match[1]);
}
