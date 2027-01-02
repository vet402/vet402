import { addrEq, contentHash, httpsHost, inspectOffer, readOffer, type Binding, type Offer } from "./lock.js";

export type ParseNameFailReason = "name_not_canonical" | "name_case_mismatch" | "name_unbound";
export type ResolveNameFailReason =
  | ParseNameFailReason
  | "name_not_exact"
  | "name_chain_mismatch"
  | "name_not_payable"
  | "name_ambiguous"
  | "payee_mismatch"
  | "offer_invalid";

export type Seen = { registered: Offer[]; live: Offer | null };

const HOST_PREFIX = "host:";
const ERC_PREFIX = "erc8004:eip155:";
const LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const ASCII_RE = /^[\x00-\x7f]*$/;
const HAS_UPPER = /[A-Z]/;
const CF_CC = /[\p{Cc}\p{Cf}]/u;

const decOk = (s: string): boolean => /^(0|[1-9][0-9]*)$/.test(s);

/** A URL parser reads any host whose last label is a number as an IPv4 address, also 127.1 and 127.0.0.01. */
const isIpv4 = (host: string): boolean => /(?:^|\.)(?:\d+|0x[0-9a-f]*)$/i.test(host);

function hostLabels(host: string): string[] | null {
  if (host.length < 1 || host.length > 253 || host.endsWith(".")) return null;
  const labels = host.split(".");
  if (labels.length < 2) return null;
  for (const label of labels) {
    if (label.length < 1 || label.length > 63 || !LABEL_RE.test(label)) return null;
    if (label.startsWith("xn--")) return null;
  }
  if (host === "localhost" || isIpv4(host) || host.includes(":")) return null;
  return labels;
}

function hostCanonical(host: string): boolean {
  return hostLabels(host) !== null;
}

function ercCanonical(rest: string): { chain: string; agent: string } | null {
  const i = rest.lastIndexOf(":");
  if (i <= 0) return null;
  const chain = rest.slice(0, i);
  const agent = rest.slice(i + 1);
  if (!decOk(chain) || !decOk(agent)) return null;
  return { chain, agent };
}

function hostIdUnbound(host: string): boolean {
  return host === "localhost" || isIpv4(host) || host.includes(":");
}

function parseCanonical(raw: string): { kind: "host" | "erc8004"; canonical_id: string } | null {
  if (raw.startsWith(HOST_PREFIX)) {
    const host = raw.slice(HOST_PREFIX.length);
    if (!host || hostIdUnbound(host) || !hostCanonical(host)) return null;
    return { kind: "host", canonical_id: raw };
  }
  if (raw.startsWith(ERC_PREFIX)) {
    const inner = ercCanonical(raw.slice(ERC_PREFIX.length));
    if (!inner) return null;
    return { kind: "erc8004", canonical_id: raw };
  }
  return null;
}

function looksUnbound(raw: string): boolean {
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(raw)) return true;
  if (raw.includes("/") || raw.includes("?") || raw.includes("#")) return true;
  if (raw.includes("@")) return true;
  if (/^[\w.-]+\.\w+(?::\d+)?(?:\/|$)/.test(raw) && !raw.startsWith(HOST_PREFIX) && !raw.startsWith("erc8004:")) return true;
  if (!raw.includes(":") && /^[a-z0-9.-]+$/i.test(raw) && raw.includes(".")) return true;
  return false;
}

export function parseName(raw: unknown): { ok: true; kind: "host" | "erc8004"; canonical_id: string } | { ok: false; reason: ParseNameFailReason } {
  if (typeof raw !== "string") return { ok: false, reason: "name_not_canonical" };
  const s = raw;
  if (s !== s.trim() || CF_CC.test(s) || /\s/.test(s)) return { ok: false, reason: "name_not_canonical" };
  if (!ASCII_RE.test(s)) return { ok: false, reason: "name_not_canonical" };
  if (looksUnbound(s)) return { ok: false, reason: "name_unbound" };
  if (s.startsWith(HOST_PREFIX) && hostIdUnbound(s.slice(HOST_PREFIX.length))) return { ok: false, reason: "name_unbound" };
  const lower = s.toLowerCase();
  const parsed = parseCanonical(s);
  if (parsed) return { ok: true, ...parsed };
  if (HAS_UPPER.test(s) && parseCanonical(lower)) return { ok: false, reason: "name_case_mismatch" };
  return { ok: false, reason: "name_not_canonical" };
}

function offerValidForName(kind: "host" | "erc8004", canonical_id: string, offer: Offer): boolean {
  return offer.canonical_id === canonical_id && (kind !== "host" || httpsHost(offer.url) === canonical_id.slice(HOST_PREFIX.length));
}

function ercAgentId(canonical_id: string): string | null {
  if (!canonical_id.startsWith(ERC_PREFIX)) return null;
  const inner = ercCanonical(canonical_id.slice(ERC_PREFIX.length));
  return inner?.agent ?? null;
}

function chainMismatch(want: string, registered: Offer[]): boolean {
  const agent = ercAgentId(want);
  if (agent === null) return false;
  return registered.every((o) => o.canonical_id !== want && ercAgentId(o.canonical_id) === agent);
}

/** One registered row that cannot be read stops the whole answer: it could hide a second payee. */
function readSeen(seen: unknown): { registered: Offer[]; unreadable: boolean; live: unknown } | null {
  try {
    const { registered, live } = seen as Seen;
    if (!Array.isArray(registered)) return null;
    const rows: Offer[] = [];
    for (let i = 0; i < registered.length; i += 1) {
      const row = rowAt(registered, i);
      if (row === null) return { registered: [], unreadable: true, live };
      rows.push(row);
    }
    return { registered: rows, unreadable: false, live };
  } catch {
    return null;
  }
}

function rowAt(rows: readonly unknown[], i: number): Offer | null {
  try {
    return readOffer(rows[i]);
  } catch {
    return null;
  }
}

export function resolveName(
  raw: unknown,
  seen: Seen,
): { ok: true; binding: Binding } | { ok: false; reason: ResolveNameFailReason } {
  const parsed = parseName(raw);
  if (!parsed.ok) return parsed;
  const snap = readSeen(seen);
  if (snap === null) return { ok: false, reason: "name_unbound" };
  const registered = snap.registered;
  if (snap.unreadable) return { ok: false, reason: "offer_invalid" };
  if (registered.length === 0) return { ok: false, reason: "name_unbound" };

  const exact = registered.filter((o) => o.canonical_id === parsed.canonical_id);
  if (exact.length === 0) {
    if (parsed.kind === "erc8004" && chainMismatch(parsed.canonical_id, registered)) return { ok: false, reason: "name_chain_mismatch" };
    return { ok: false, reason: "name_not_exact" };
  }

  const live = inspectOffer(snap.live);
  if (live === "absent") return { ok: false, reason: "name_not_payable" };
  if (live === "url") return { ok: false, reason: "name_not_exact" };
  if (live === "fields") return { ok: false, reason: "offer_invalid" };
  if (!offerValidForName(parsed.kind, parsed.canonical_id, live)) return { ok: false, reason: "offer_invalid" };

  const regOk = exact.filter((o) => offerValidForName(parsed.kind, parsed.canonical_id, o));
  const sameTriple = regOk.filter((o) => o.url === live.url && o.network === live.network && addrEq(o.asset, live.asset));
  if (sameTriple.length === 0) return { ok: false, reason: "payee_mismatch" };

  const payTos = new Set(sameTriple.map((o) => o.pay_to.toLowerCase()));
  if (payTos.size > 1) return { ok: false, reason: "name_ambiguous" };

  const regPay = sameTriple[0]!.pay_to;
  if (!addrEq(regPay, live.pay_to)) return { ok: false, reason: "payee_mismatch" };

  const binding: Binding = {
    kind: parsed.kind,
    canonical_id: parsed.canonical_id,
    url: live.url,
    network: live.network,
    asset: live.asset,
    pay_to: live.pay_to,
    content_hash: contentHash({
      canonical_id: parsed.canonical_id,
      url: live.url,
      network: live.network,
      asset: live.asset,
      pay_to: live.pay_to,
    }),
  };
  return { ok: true, binding };
}

/** Text a seller wrote, for a person to read. It never reaches the binding. */
export function describeForHuman(text: unknown): { untrusted_text: { name: string | null; description: string | null } } {
  const clean = (v: unknown, max: number): string | null => {
    if (typeof v !== "string") return null;
    const out = v.replace(/[\p{Cc}\p{Cf}\n\r\t\v\f]/gu, " ").replace(/ +/g, " ");
    return [...out].slice(0, max).join("");
  };
  try {
    if (typeof text !== "object") throw new Error("not a record");
    const { name, description } = text as { name?: unknown; description?: unknown };
    return { untrusted_text: { name: clean(name, 80), description: clean(description, 300) } };
  } catch {
    return { untrusted_text: { name: null, description: null } };
  }
}
