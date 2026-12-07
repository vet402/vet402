// ============================================================
// pay_to_flags (2026-12-07, observe only): is a payTo vet402 shows on a decision listed as a digital
// currency address on OFAC's Specially Designated Nationals (SDN) list?
//
// Source: https://www.treasury.gov/ofac/downloads/sdn.csv (US Treasury, public, no key, no fee, a US
// government work, so not under copyright). The SDN row's Remarks carry "Digital Currency Address - <CUR>
// <address>". scripts/ofac-sdn-snapshot.ts reads that file and writes ./ofac-sdn-snapshot.json, which this
// module bundles. The daily surface-canary workflow re-reads the live list and opens an issue when the
// committed snapshot no longer matches (no Vercel cron, no DB table).
//
// Observe only: the flags are shown next to the decision. decidePayer does not read them and no
// ALLOW / WARN / BLOCK changes because of them. A match is a lookup in a public list, not a sanctions
// screening verdict (DECISION_DISCLAIMER still applies).
// ============================================================
import snapshot from "./ofac-sdn-snapshot.json";

export const OFAC_SDN_SOURCE_URL = "https://www.treasury.gov/ofac/downloads/sdn.csv";

export type SdnAddress = {
  /** EVM addresses lowercase, every other address as published. */
  address: string;
  /** The currency code OFAC wrote next to the address (ETH, USDC, XBT, SOL, TRX, ...). */
  currency: string;
  /** SDN entry number (ent_num). */
  entry_id: string;
  /** SDN name of that entry. */
  entry_name: string;
};

export type SdnSnapshot = {
  list: "ofac_sdn";
  source_url: string;
  /** When scripts/ofac-sdn-snapshot.ts read the source (ISO 8601 UTC). */
  fetched_at: string;
  /** sha256 of the normalized address list (address|currency|entry_id per line, sorted). */
  addresses_sha256: string;
  addresses: SdnAddress[];
};

/** One hit: a payTo on this decision that is on a public list. */
export type PayToFlag = {
  /** The account address (EVM lowercase, CAIP-10 prefix removed). */
  pay_to: string;
  list: "ofac_sdn";
  entry_id: string;
  entry_name: string;
  currency: string;
  source_url: string;
  fetched_at: string;
};

const EVM_RE = /^0x[0-9a-fA-F]{40}$/;
const normalize = (a: string): string => (EVM_RE.test(a) ? a.toLowerCase() : a);

/** Minimal RFC 4180 reader (quoted fields, doubled quotes, CRLF). sdn.csv has no header row. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += c;
      continue;
    }
    if (c === '"') quoted = true;
    else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += c;
  }
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

const DCA_RE = /Digital Currency Address - ([A-Za-z0-9]+)\s+([A-Za-z0-9]+)/g;

/** Every digital currency address in sdn.csv (columns: ent_num, SDN_Name, ..., Remarks last). */
export function sdnAddressesFromCsv(csv: string): SdnAddress[] {
  const seen = new Set<string>();
  const out: SdnAddress[] = [];
  for (const r of parseCsv(csv)) {
    if (r.length < 12) continue;
    const entryId = r[0].trim();
    const name = r[1].trim();
    const remarks = r[11];
    for (const m of remarks.matchAll(DCA_RE)) {
      const address = normalize(m[2]);
      const k = `${address}|${m[1]}|${entryId}`;
      if (seen.has(k)) continue;
      seen.add(k);
      out.push({ address, currency: m[1], entry_id: entryId, entry_name: name });
    }
  }
  out.sort((a, b) => (a.address === b.address ? a.entry_id.localeCompare(b.entry_id) : a.address < b.address ? -1 : 1));
  return out;
}

export const SDN_SNAPSHOT = snapshot as SdnSnapshot;

function indexOf(s: SdnSnapshot): Map<string, SdnAddress[]> {
  const m = new Map<string, SdnAddress[]>();
  for (const a of s.addresses) {
    const k = normalize(a.address);
    const list = m.get(k);
    if (list) list.push(a);
    else m.set(k, [a]);
  }
  return m;
}

const defaultIndex = indexOf(SDN_SNAPSHOT);

/**
 * Flags for the payTo addresses shown on one decision. Each distinct payTo is looked up once, in the order
 * given. Empty when nothing matches. Pure: reads only the bundled snapshot (or the one passed in tests).
 */
export function payToFlagsOf(payTos: ReadonlyArray<string | null | undefined>, snap: SdnSnapshot = SDN_SNAPSHOT): PayToFlag[] {
  const index = snap === SDN_SNAPSHOT ? defaultIndex : indexOf(snap);
  const out: PayToFlag[] = [];
  const done = new Set<string>();
  for (const p of payTos) {
    if (typeof p !== "string") continue;
    // facts.payees carry CAIP-10 (`eip155:8453:0x…`): look up the account part only.
    const addr = p.includes(":") ? p.slice(p.lastIndexOf(":") + 1) : p;
    if (addr === "") continue;
    const k = normalize(addr);
    if (done.has(k)) continue;
    done.add(k);
    for (const hit of index.get(k) ?? []) {
      out.push({
        pay_to: k,
        list: "ofac_sdn",
        entry_id: hit.entry_id,
        entry_name: hit.entry_name,
        currency: hit.currency,
        source_url: snap.source_url,
        fetched_at: snap.fetched_at,
      });
    }
  }
  return out;
}

/** The payTo fields one role=payer decision shows. Structural so decide.ts passes its input as is. */
export type PayerPayTos = {
  verifiedTerms?: { pay_to: string } | null;
  verifiedPayToByNetwork?: ReadonlyArray<{ pay_to: string }>;
  facts: { payees: readonly string[] };
};

/** pay_to_flags for a role=payer decision: verified_terms first, then the per-chain list, then facts.payees. */
export function payToFlagsForPayer(input: PayerPayTos, snap: SdnSnapshot = SDN_SNAPSHOT): PayToFlag[] {
  return payToFlagsOf(
    [input.verifiedTerms?.pay_to, ...(input.verifiedPayToByNetwork ?? []).map((v) => v.pay_to), ...input.facts.payees],
    snap,
  );
}
