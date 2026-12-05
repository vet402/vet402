// Waitlist input for POST /api/v1/waitlist.
// host is optional. It is packed onto the first line of note (`host=<hostname>`)
// so a count can group by listing without a new column. Production SQL is unchanged.

import { parseSellerHostParam } from "@/lib/sellers/host";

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

/** First line `host=<hostname>` when a host was accepted. The rest is the free-text note. */
export function packWaitlistNote(host: string | null, userNote: string | null): string | null {
  const body = (userNote ?? "").slice(0, NOTE_LIMIT);
  if (!host) return body.length > 0 ? body : null;
  const prefix = `host=${host}\n`;
  const room = NOTE_LIMIT - prefix.length;
  const rest = room > 0 ? body.slice(0, room) : "";
  if (rest.length === 0) return `host=${host}`.slice(0, NOTE_LIMIT);
  return `${prefix}${rest}`.slice(0, NOTE_LIMIT);
}

export function hostFromWaitlistNote(note: string | null): string | null {
  if (!note) return null;
  const line = note.split("\n", 1)[0] ?? "";
  const match = /^host=(.+)$/.exec(line);
  if (!match?.[1]) return null;
  return parseSellerHostParam(match[1]);
}
