// ============================================================
// 目録に書いてある条件（網・資産・額・受取先）。vet402 が買って確かめた条件（verified_terms）が無い答えにだけ足す。
// 入口: listedTermsOf、listedPriceOf、ListedTerms。判定・照合・要約の do には使わない。
//
// 1 つの掲載が、いくつもの網の accept を持つことがある。主の列は 1 つの網だけなので、聞かれた網の accept を選ぶ。
// 聞かれた網の accept が無ければ、別の網の条件で代わりにしない（null）。
// ============================================================
import { canonicalNetworkId } from "@/lib/observatory/chains";
import { amountText, amountUnreadable, tokenAmountOf, type TokenAmount } from "./amount";

/** x402_endpoints の、条件の列。 */
export type StoredTerms = { network: string | null; asset: string | null; amount: string | null; pay_to: string | null; raw_accepts: unknown };

export type ListedTerms = {
  about: string;
  network: string;
  asset: string | null;
  amount: string | null;
  asset_symbol?: string;
  amount_decimal?: string;
  pay_to: string | null;
};

export const LISTED_TERMS_ABOUT = "The seller's listing, unconfirmed by vet402. The live 402 decides.";

/** 目録の値は売り手の文でありうる。番地と資産の id の形だけを写す。 */
const ID = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$/;
const NETWORK = /^[a-z0-9]{2,16}(?::[A-Za-z0-9]{1,64})?$/;
const idOf = (v: unknown): string | null => (typeof v === "string" && ID.test(v) ? v : null);
const unitsOf = (v: unknown): string | null => (typeof v === "string" && /^\d{1,78}$/.test(v) ? v : null);

type Terms = Omit<ListedTerms, "about" | "asset_symbol" | "amount_decimal">;

function acceptOf(raw: unknown): Terms | null {
  if (typeof raw !== "object" || raw === null) return null;
  const a = raw as Record<string, unknown>;
  const network = typeof a.network === "string" && NETWORK.test(a.network) ? canonicalNetworkId(a.network) : null;
  return network ? { network, asset: idOf(a.asset), amount: unitsOf(a.amount ?? a.maxAmountRequired), pay_to: idOf(a.payTo) } : null;
}

/** 額を読める資産と桁の時だけ。Hedera と XRPL は、目録の額の単位が決まらないので読まない。 */
const amountOf = (t: Terms): TokenAmount | null => (amountUnreadable(t.network) ? null : tokenAmountOf(t.network, t.asset, t.amount));

function termsOf(stored: StoredTerms, network: string | undefined): Terms | null {
  const main = acceptOf({ network: stored.network, asset: stored.asset, amount: stored.amount, payTo: stored.pay_to });
  const wanted = network ? canonicalNetworkId(network) : main?.network;
  if (!wanted) return null;
  const accepts = (Array.isArray(stored.raw_accepts) ? stored.raw_accepts : []).flatMap((a) => acceptOf(a) ?? []).filter((a) => a.network === wanted);
  const picked = accepts.find((a) => amountOf(a)) ?? accepts[0] ?? (main?.network === wanted ? main : null);
  return picked && (picked.pay_to || picked.amount) ? picked : null;
}

/** 聞かれた網（無ければ掲載の主の網）の条件。無ければ null。 */
export function listedTermsOf(stored: StoredTerms | null | undefined, network?: string): ListedTerms | null {
  const t = stored ? termsOf(stored, network) : null;
  if (!t) return null;
  const known = amountOf(t);
  return {
    about: LISTED_TERMS_ABOUT,
    network: t.network,
    asset: t.asset,
    amount: t.amount,
    ...(known ? { asset_symbol: known.symbol, amount_decimal: amountText(known).split(" ")[0]! } : {}),
    pay_to: t.pay_to,
  };
}

/** 「0.003 USDC」。桁か資産が分からなければ null。 */
export function listedPriceOf(stored: StoredTerms | null | undefined, network?: string | null): string | null {
  const t = stored ? termsOf(stored, network ?? undefined) : null;
  const known = t ? amountOf(t) : null;
  return known ? amountText(known) : null;
}
