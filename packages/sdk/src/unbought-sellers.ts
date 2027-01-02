/**
 * `unboughtSellers`: a limit the caller sets for payments that vet402's record does not confirm. Without it nothing changes.
 *
 * Every payment the hooks would sign without a matching record counts, and a listed shop that vet402 has not bought from
 * yet may pass. The amount is reserved as the last step before the signature and is not given back: a signed payment may
 * still settle.
 */
import { BEFORE_PAY_MESSAGE_MAX } from "./before-pay.js";
import { canonicalListingNetwork, sameAddress } from "./terms-match.js";

export type UnboughtSellersLedger = {
  /** Adds `amount` when the total stays at or under `maxTotal`. True: added. Anything else stops the payment. */
  reserve(amount: bigint, maxTotal: bigint): Promise<boolean>;
};

/** Amounts are decimal strings in the smallest unit of the asset. */
export type UnboughtSellers = {
  network: string;
  asset: string;
  maxPerPayment: string;
  maxTotal: string;
  /** Without one, the total lives as long as the hook. */
  ledger?: UnboughtSellersLedger;
  /** Called after the reservation. When it throws, nothing is signed. */
  onAllowed?: (payment: { network: string; asset: string; amount: string; payTo: string }) => void | Promise<void>;
};

type Stop = { abort: true; reason: string };
type Row = Record<string, unknown>;

/** The words of a WARN that says only that vet402 has not bought here yet. Same sets as warn-kind.ts on the server. */
const NEUTRAL: ReadonlySet<unknown> = new Set(["l0_pass", "l2_undeclared", "erc8004_registered", "history_ok"]);
const NO_PURCHASE: ReadonlySet<unknown> = new Set(["l1_not_attempted", "l2_not_checked"]);

const codesOf = (row: Row): unknown[] => (Array.isArray(row.reason_codes) ? row.reason_codes : []);
const isRow = (v: unknown): v is Row => typeof v === "object" && v !== null && !Array.isArray(v);

/** Listed, not bought yet, no other reason, and the paid option differs from the record only in an amount that was not compared. */
export function isUnboughtListing(body: Row, paidRows: readonly Row[]): boolean {
  const codes = codesOf(body);
  return (
    body.recommendation === "WARN" &&
    body.not_in_catalog !== true &&
    // vet402 stopped its own buying, so "not bought yet" may be old.
    body.spending_halted !== true &&
    codes.includes("l1_not_attempted") &&
    codes.every((c) => NEUTRAL.has(c) || NO_PURCHASE.has(c)) &&
    paidRows.length === 1 &&
    codesOf(paidRows[0]!).length === 1 &&
    codesOf(paidRows[0]!)[0] === "price_unverified"
  );
}

const stop = (why: string, code: string): Stop => ({
  abort: true,
  reason: `unboughtSellers: ${why} (${code}). See https://vet402.com/x402/check-a-seller`.slice(0, BEFORE_PAY_MESSAGE_MAX),
});

function limit(name: string, raw: unknown): bigint {
  if (typeof raw !== "string" || !/^[0-9]{1,78}$/.test(raw) || BigInt(raw) === 0n) {
    throw new TypeError(`unboughtSellers.${name} has to be a whole number above zero, as a string in the smallest unit of the asset`);
  }
  return BigInt(raw);
}

function text(name: string, raw: unknown): string {
  if (typeof raw !== "string" || raw.trim() === "") throw new TypeError(`unboughtSellers.${name} is missing`);
  return raw.trim();
}

function memoryLedger(): UnboughtSellersLedger {
  let held = 0n;
  return {
    reserve: async (amount, maxTotal) => {
      if (held + amount > maxTotal) return false;
      held += amount;
      return true;
    },
  };
}

const isHex = (v: string): boolean => /^0x[0-9a-f]+$/i.test(v);
const sameAsset = (a: string, b: string): boolean => (isHex(a) && isHex(b) ? sameAddress(a, b) : a === b);

/** What the payment will move. Null when it cannot be read, or when two fields name two amounts. */
function paymentOf(option: unknown): { scheme: unknown; network: string; asset: string; payTo: string; amount: bigint } | null {
  if (!isRow(option)) return null;
  const amounts = [option.amount, option.maxAmountRequired].filter((v) => v !== undefined && v !== null);
  const { network, asset, payTo, scheme } = option;
  const amount = amounts[0];
  if (typeof amount !== "string" || !/^[0-9]{1,78}$/.test(amount) || amounts.some((v) => v !== amount)) return null;
  if (typeof network !== "string" || typeof asset !== "string" || typeof payTo !== "string") return null;
  return { scheme, network: canonicalListingNetwork(network.trim()), asset: asset.trim(), payTo, amount: BigInt(amount) };
}

/** Reserves one payment. `selected`: the option being paid. Without it the 402 has to have one option. */
export type UnboughtGate = (paymentRequired: unknown, selected: unknown) => Promise<Stop | undefined>;

/** Throws on a setting that is missing or unreadable, so that no default takes its place. */
export function unboughtGate(options: UnboughtSellers | undefined): UnboughtGate | null {
  if (options === undefined) return null;
  if (!isRow(options)) throw new TypeError("unboughtSellers has to be an object");
  const network = canonicalListingNetwork(text("network", options.network));
  const asset = text("asset", options.asset);
  const maxPerPayment = limit("maxPerPayment", options.maxPerPayment);
  const maxTotal = limit("maxTotal", options.maxTotal);
  if (maxPerPayment > maxTotal) throw new TypeError("unboughtSellers.maxPerPayment is above maxTotal");
  const { ledger = memoryLedger(), onAllowed } = options;
  if (typeof ledger?.reserve !== "function") throw new TypeError("unboughtSellers.ledger has no reserve function");
  if (onAllowed !== undefined && typeof onAllowed !== "function") throw new TypeError("unboughtSellers.onAllowed has to be a function");

  return async (paymentRequired, selected) => {
    const offers = isRow(paymentRequired) && Array.isArray(paymentRequired.accepts) ? paymentRequired.accepts : [];
    if (!selected && offers.length !== 1) return stop("the 402 has several options and the one to pay is not known yet", "unbought_option_not_known");
    const p = paymentOf(selected || offers[0]);
    if (p === null) return stop("the payment could not be read", "unbought_payment_unreadable");
    // Another scheme can let the seller take more than this amount, or take it again.
    if (p.scheme !== "exact") return stop("only the exact scheme is allowed here", "unbought_scheme");
    if (p.network !== network || !sameAsset(p.asset, asset)) return stop("another network or asset than the limit", "unbought_network_or_asset");
    if (p.amount > maxPerPayment) return stop("above maxPerPayment", "unbought_max_per_payment");
    try {
      if ((await ledger.reserve(p.amount, maxTotal)) !== true) return stop("maxTotal is reached", "unbought_max_total");
    } catch {
      return stop("the total could not be read or saved", "unbought_ledger_failed");
    }
    try {
      await onAllowed?.({ network: p.network, asset: p.asset, amount: p.amount.toString(), payTo: p.payTo });
    } catch {
      return stop("onAllowed threw", "unbought_on_allowed_failed");
    }
    return undefined;
  };
}
