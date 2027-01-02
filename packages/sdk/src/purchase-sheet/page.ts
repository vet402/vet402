/**
 * One purchase as one HTML page that a person can read and keep. The page is a single file: no script, and nothing
 * is loaded from outside. The outcome, the lines and the amounts come from `purchaseSheet`. The page says that it
 * checked no chain and no signature.
 */
import { isKnownUsdc6 } from "../terms-match.js";
import { purchaseSheet, type LineState, type PurchaseParts, type PurchaseSheet, type SheetLine, type SheetOutcome, type SheetPart } from "./sheet.js";

export type PurchasePageResult = { ok: true; html: string } | { ok: false; problems: string[] };

const PART_TITLE: Record<SheetPart, string> = {
  offer: "Price the buyer signed",
  decision: "vet402 answer before paying",
  approval: "Approval by a person",
  payment: "Payment on the chain",
  answer: "Answer from the shop",
  delivery_proof: "Delivery proof",
  refund: "Money back on the chain",
};

export const OUTCOME_SENTENCE: Record<SheetOutcome, string> = {
  contradicts: "These records do not agree with each other.",
  refunded: "Paid, and all of it came back.",
  partly_refunded: "Paid, and part of it came back.",
  delivered: "Paid, and the shop answered with success.",
  paid_not_delivered: "Paid, and the shop answered without success.",
  paid_answer_unknown: "Paid. There is no record of the answer.",
  not_proven: "These records do not prove a payment.",
};

const STATE_TEXT: Record<LineState, string> = {
  agrees: "Agrees",
  missing: "No record",
  differs: "Does not agree",
  not_checked: "Not checked in full",
  none_found: "None found",
};

const FIELD_TITLE: Record<string, string> = {
  url: "URL", method: "Method", network: "Network", asset: "Token", pay_to: "Paid to", amount: "Amount", max_amount: "Most that was approved", at_ms: "Time",
  as_of_ms: "Time", verdict: "Verdict", signature: "Signature", tx: "Transaction", from: "From", to: "To", final: "Final on the chain", status: "HTTP status",
  sha256: "SHA-256 of the answer", bytes: "Size in bytes", body_sha256: "SHA-256 of the answer",
};

export const NOTE_SENTENCE: Record<string, string> = {
  offer_time_from_journal: "The time of the signed price was taken from the buyer's own journal.",
  payment_not_looked_up: "The payment was not looked up on the chain.",
  payment_not_found: "The chain has no successful payment of this purchase under that transaction.",
  payment_not_read: "The chain could not be read, so nothing is known about the payment.",
  refund_not_read: "The chain could not be read for a refund.",
  refund_matched_by_address: "A transfer back names no purchase. It was matched by token, shop and payer.",
  more_than_one_transfer_back: "The shop sent this payer more than one transfer. The first one is shown.",
};

/** Control, direction and zero-width characters are written out, so that text on the page reads as it is. */
const UNSEEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}]/gu;
const text = (s: string): string =>
  s.replace(UNSEEN, (c) => (c === "\n" ? c : `\\u{${c.codePointAt(0)!.toString(16)}}`))
    .replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** In JSON they are written as JSON escapes, so that a copy parses back to the same records. */
const json = (value: unknown): string =>
  text(JSON.stringify(value, null, 2).replace(UNSEEN, (c) => (c === "\n" ? c : c.split("").map((unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, "0")}`).join(""))));

/** `toISOString` throws after the year 275760, and the sheet takes any whole number. */
const time = (ms: number): string => (ms <= 8_640_000_000_000_000 ? new Date(ms).toISOString().replace("T", " ").replace(/(\.000)?Z$/, " UTC") : `${ms} ms`);

function money(units: string | null, network: string, asset: string): string {
  if (units === null) return "Not known";
  if (!isKnownUsdc6(network, asset)) return `${units} units`;
  const [whole, rest] = [units.padStart(7, "0").slice(0, -6), units.padStart(7, "0").slice(-6).replace(/0+$/, "")];
  return `${whole}${rest ? `.${rest}` : ""} USDC`;
}

/** The URL as it was compared. It is a link only when it is plain. Otherwise its host is named, in ASCII, so that a look-alike shows. */
function link(raw: string): string {
  const { username, password, hostname } = new URL(raw);
  const plain = username === "" && password === "" && /^[\x21-\x7e]+$/.test(raw);
  return plain ? `<a href="${text(raw)}" rel="noreferrer noopener">${text(raw)}</a>` : `${text(raw)} (host ${text(hostname)})`;
}

function value(key: string, v: unknown, record: Record<string, unknown>): string {
  if (v === null) return "Not known";
  if (key === "url") return link(v as string);
  if (key === "at_ms" || key === "as_of_ms") return text(time(v as number));
  if (key === "amount" || key === "max_amount") {
    const shown = money(v as string, record.network as string, record.asset as string);
    return text(shown.endsWith("USDC") ? `${shown} (${v as string} units)` : shown);
  }
  if (key === "signature") return v === "not_checked" ? "Not checked" : v === "valid" ? "Valid" : "Not valid";
  if (key === "final") return v ? "Yes" : "No";
  return text(String(v));
}

function section(line: SheetLine, parts: PurchaseParts): string {
  const record = parts[line.part];
  const names = (keys: string[]): string => text(keys.map((k) => (FIELD_TITLE[k] ?? k).toLowerCase().replace("url", "URL")).join(", "));
  const said = [
    line.differs.length > 0 ? `<p class="bad">Does not agree: ${names(line.differs)}.</p>` : "",
    line.compared.length > 0 ? `<p class="note">Compared: ${names(line.compared)}.</p>` : "",
  ].join("");
  const rows = record === null || record === "none" ? ""
    : `<dl>${Object.entries(record).map(([k, v]) => `<dt>${text(FIELD_TITLE[k] ?? k)}</dt><dd>${value(k, v, record)}</dd>`).join("")}</dl>`;
  const state = line.part === "offer" || line.differs.length > 0 ? "" : `<p class="state ${line.state}">${STATE_TEXT[line.state]}</p>`;
  return `<section id="${line.part}"><h2>${PART_TITLE[line.part]}</h2>${state}${said}${rows}</section>`;
}

const CSS = `:root{color-scheme:light dark;--ink:#16181d;--soft:#5a606b;--line:#d9dce1;--bad:#b3261e}
@media(prefers-color-scheme:dark){:root{--ink:#eceef1;--soft:#a3a9b4;--line:#383c44;--bad:#ff9a90}}
body{margin:0 auto;padding:32px 20px 64px;max-width:680px;font:16px/1.55 system-ui,sans-serif;color:var(--ink);overflow-wrap:anywhere}
h1{font-size:16px;font-weight:600;margin:0;color:var(--soft)}
#outcome{font-size:28px;line-height:1.25;font-weight:650;margin:4px 0 24px;text-wrap:balance}
h2{font-size:18px;margin:0}
section{border-top:1px solid var(--line);padding:20px 0}
dl{display:grid;grid-template-columns:minmax(112px,200px) 1fr;gap:6px 16px;margin:12px 0 0}
dt{color:var(--soft)}dd{margin:0;font-variant-numeric:tabular-nums}
#amounts dd{font-weight:650}
p{margin:4px 0 0}.note,.missing,.none_found,.not_checked{color:var(--soft)}.bad{color:var(--bad);font-weight:600}
a{color:inherit}a:focus-visible,summary:focus-visible{outline:2px solid;outline-offset:3px}
summary{cursor:pointer;padding:12px 0;font-weight:600}pre{white-space:pre-wrap;font-size:13px;margin:0}
@media print{summary{display:none}}
@media(max-width:480px){dl{grid-template-columns:1fr;gap:0}dd{margin-bottom:10px}}`;

/** `notes` are the ones of `gatherPurchase`. Another note is shown as it is. */
export function purchasePage(input: unknown, notes: readonly string[] = []): PurchasePageResult {
  let parts: PurchaseParts;
  let sheet: PurchaseSheet;
  try {
    // One copy, so that the page shows the values that were compared.
    parts = structuredClone(input) as PurchaseParts;
    const r = purchaseSheet(parts);
    if (!r.ok) return r;
    sheet = r.sheet;
  } catch {
    return { ok: false, problems: ["input"] };
  }
  const { network, asset } = parts.offer;
  const amount = (title: string, units: string | null): string => `<dt>${title}</dt><dd>${text(money(units, network, asset))}</dd>`;
  const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="referrer" content="no-referrer"><title>Purchase record</title><style>${CSS}</style></head>
<body><main>
<h1>Purchase record</h1>
<p id="outcome">${OUTCOME_SENTENCE[sheet.outcome]}</p>
<section id="amounts"><h2>Amounts</h2><dl>${amount("Paid", sheet.paid_units)}${amount("Came back", sheet.returned_units)}${amount("Kept by the shop", sheet.kept_by_shop_units)}</dl></section>
${sheet.lines.map((line) => section(line, parts)).join("\n")}
${notes.length > 0 ? `<section id="notes"><h2>Notes</h2><ul>${notes.map((n) => `<li>${text(Object.hasOwn(NOTE_SENTENCE, n) ? NOTE_SENTENCE[n] : n)}</li>`).join("")}</ul></section>\n` : ""}<section id="check"><h2>Check this page</h2>
<p>This page did not read the chain, and it did not check signatures or finality. It repeats what the records below say. To check a payment yourself, look up its transaction on the chain.</p>
<p>Running <code>purchaseSheet</code> on the records below gives this hash again.</p>
<dl><dt>SHA-256 of the sheet</dt><dd>${sheet.sheet_sha256}</dd></dl>
<details><summary>Records as JSON</summary><pre>${json(parts)}</pre></details></section>
</main></body></html>
`;
  return { ok: true, html };
}
