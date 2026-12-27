// ============================================================
// offeredPayToFromProbeMeta、PaytoChangeSignals、paytoChangeSignalsOf を export する。
// 入口: offeredPayToFromProbeMeta、PaytoChangeSignals、paytoChangeSignalsOf。
// ============================================================
import { toCaip2 } from "@/lib/observatory/chains";
import type { VerifiedPayTo } from "./types";
import type { ProbeInput } from "./seller-facts";

const normPayTo = (v: string): string => (/^0x/i.test(v) ? v.toLowerCase() : v);

/** Read the primary payTo vet402 saw in an L0 probe's raw_response_meta.offered. */
export function offeredPayToFromProbeMeta(meta: unknown, catalogNetwork: string | null): string | null {
  if (!meta || typeof meta !== "object") return null;
  const offered = (meta as { offered?: { payTo?: string; network?: string }[] }).offered;
  if (!Array.isArray(offered) || offered.length === 0) return null;
  const want = catalogNetwork ? (toCaip2(catalogNetwork) ?? catalogNetwork) : null;
  const row =
    want !== null
      ? (offered.find((a) => (toCaip2(a.network ?? "") ?? a.network) === want) ?? null)
      : offered[0];
  const pt = row?.payTo;
  return typeof pt === "string" && pt.trim() !== "" ? normPayTo(pt) : null;
}

export type PaytoChangeSignals = {
  /** The payTo in use now differs from an earlier one (a pass probe or a delivered purchase) and has no delivered proof on that network. */
  unverified: boolean;
  /** The new payTo is a registered verified payee wallet (declaration only). */
  declared: boolean;
  previousPayTo: string | null;
  currentPayTo: string | null;
  network: string | null;
};

function verifiedPayToHit(verified: readonly VerifiedPayTo[], network: string | null, payTo: string): boolean {
  if (!network) return false;
  const net = toCaip2(network) ?? network;
  const pt = normPayTo(payTo);
  return verified.some((v) => (toCaip2(v.network) ?? v.network) === net && normPayTo(v.pay_to) === pt);
}

/**
 * Compare the payTo of the listing now with the payTo of the purchases vet402 saw delivered on the same network.
 * Null when the listing names no payTo or network, or when no delivered purchase on that network is on record.
 */
function listedPayToWithoutDelivery(
  listedPayTo: string | null,
  network: string | null,
  verified: readonly VerifiedPayTo[],
): { previous: string; current: string } | null {
  if (!network || !listedPayTo || listedPayTo.trim() === "") return null;
  const net = toCaip2(network) ?? network;
  const onNetwork = verified.filter((v) => (toCaip2(v.network) ?? v.network) === net);
  if (onNetwork.length === 0) return null;
  const current = normPayTo(listedPayTo.trim());
  if (onNetwork.some((v) => normPayTo(v.pay_to) === current)) return null;
  const latest = onNetwork.reduce((a, b) => (Date.parse(b.verified_at) > Date.parse(a.verified_at) ? b : a));
  return { previous: normPayTo(latest.pay_to), current };
}

/**
 * Two readings, either one is enough. First, the payTo listed now against the payTo of delivered purchases on the
 * same network (rules 2026-12-27.2). Second, compare the newest pass probe that carries a readable payTo with the latest earlier pass probe whose payTo differs.
 * probesNewestFirst: newest first, as in seller-facts.
 */
export function paytoChangeSignalsOf(
  probesNewestFirst: readonly (ProbeInput & { rawMeta?: unknown })[],
  verified: readonly VerifiedPayTo[],
  verifiedPayeeWallets: ReadonlySet<string>,
  catalogNetwork: string | null,
  listedPayTo: string | null = null,
): PaytoChangeSignals {
  const none: PaytoChangeSignals = {
    unverified: false,
    declared: false,
    previousPayTo: null,
    currentPayTo: null,
    network: catalogNetwork,
  };
  const listed = listedPayToWithoutDelivery(listedPayTo, catalogNetwork, verified);
  if (listed) {
    return {
      unverified: true,
      declared: verifiedPayeeWallets.has(listed.current),
      previousPayTo: listed.previous,
      currentPayTo: listed.current,
      network: catalogNetwork,
    };
  }
  const passes = probesNewestFirst.filter((p) => p.verdict === "pass");
  const readable: { payTo: string; meta: unknown }[] = [];
  for (const p of passes) {
    const fromMeta = p.rawMeta !== undefined ? offeredPayToFromProbeMeta(p.rawMeta, catalogNetwork) : null;
    const pt =
      fromMeta ??
      (p.payTo && p.payTo !== "declared" && p.payTo !== "changed" ? normPayTo(p.payTo) : null);
    if (pt) readable.push({ payTo: pt, meta: p.rawMeta });
  }
  if (readable.length < 2) return none;
  const current = readable[0];
  // 直前の pass だけと比べると、新しい payTo が 2 回続いた時点で信号が消える。窓（30 日）の中で、今の payTo の前に
  // 使っていた別の payTo を探す。新しい payTo に配達の実績が付くまで（または窓から落ちるまで）信号を保つ。
  const previous = readable.find((r) => r.payTo !== current.payTo);
  if (!previous) return none;
  if (verifiedPayToHit(verified, catalogNetwork, current.payTo)) return none;
  // verified_payees は財布の署名だけで登録でき、売り手にも出品にも結びつかない。宣言は情報として足すだけで、
  // 配達の実績の代わりにしない（payTo を乗っ取った者が自分の財布を登録して WARN を消せないように）。
  const declared = verifiedPayeeWallets.has(current.payTo);
  return {
    unverified: true,
    declared,
    previousPayTo: previous.payTo,
    currentPayTo: current.payTo,
    network: catalogNetwork,
  };
}