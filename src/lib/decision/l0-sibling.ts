// ============================================================
// L0 兄弟読み取り（2026-12-24.2）。判定（includeSiblingPurchases）だけ。
// この出品に L0 プローブが 1 件も無いとき、同じ resource_key・method・network・pay_to の
// 兄弟の最新プローブ 1 本が指す出品の L0 をそのまま使う。この出品自身に 30 日以内の届いた購入がある時だけ。
// ============================================================
import { sql } from "drizzle-orm";

type L0ProbeRow = {
  probedAt: string;
  verdict: string;
  dialect: string | null;
  failReason: string | null;
  priceAmount: string | null;
  priceAsset: string | null;
  payTo: string | null;
  /** 402 が示した payTo（payTo の変化の合図に使う）。 */
  rawMeta?: unknown;
};

/** 公開面・check・decision で同じ 1 文（英語・we/our/us 無し）。 */
export const L0_SIBLING_READING_NOTE =
  "This listing has not been measured at L0. The decision used the L0 reading from another listing for the same URL.";

export type L0SiblingProbeMaterial = {
  probes: L0ProbeRow[];
  l0VerdictsBeforeWindow: string[];
  l0HasProbeBeforeWindow: boolean;
  endpointId: string;
};

export type L0ProbePick = {
  probes: readonly L0ProbeRow[];
  l0VerdictsBeforeWindow: readonly string[];
  l0HasProbeBeforeWindow: boolean;
  fromSibling: boolean;
  siblingEndpointId: string | null;
};

export function pickL0Probes(input: {
  probes: readonly L0ProbeRow[];
  l0VerdictsBeforeWindow?: readonly string[];
  l0HasProbeBeforeWindow?: boolean;
  ownHasAnyL0Probe?: boolean;
  siblingL0?: L0SiblingProbeMaterial | null;
}): L0ProbePick {
  const ownVerdicts = input.l0VerdictsBeforeWindow ?? [];
  const ownHasBefore = input.l0HasProbeBeforeWindow ?? false;
  if (input.ownHasAnyL0Probe === true) {
    return {
      probes: input.probes,
      l0VerdictsBeforeWindow: ownVerdicts,
      l0HasProbeBeforeWindow: ownHasBefore,
      fromSibling: false,
      siblingEndpointId: null,
    };
  }
  const sib = input.siblingL0;
  if (sib) {
    return {
      probes: sib.probes,
      l0VerdictsBeforeWindow: sib.l0VerdictsBeforeWindow,
      l0HasProbeBeforeWindow: sib.l0HasProbeBeforeWindow,
      fromSibling: true,
      siblingEndpointId: sib.endpointId,
    };
  }
  return {
    probes: input.probes,
    l0VerdictsBeforeWindow: ownVerdicts,
    l0HasProbeBeforeWindow: ownHasBefore,
    fromSibling: false,
    siblingEndpointId: null,
  };
}

/** 兄弟 endpoint の照合（resource_key・method・network・pay_to）。ep / sib は SQL のテーブル別名。 */
export function siblingL0EndpointMatchSql(epRef: string, sibRef: string) {
  return sql`
    ${sql.raw(sibRef)}.resource_key = ${sql.raw(epRef)}.resource_key
    AND ${sql.raw(epRef)}.resource_key IS NOT NULL
    AND ${sql.raw(epRef)}.network IS NOT NULL
    AND ${sql.raw(epRef)}.pay_to IS NOT NULL
    AND ${sql.raw(sibRef)}.network = ${sql.raw(epRef)}.network
    AND lower(coalesce(${sql.raw(sibRef)}.method, 'GET')) = lower(coalesce(${sql.raw(epRef)}.method, 'GET'))
    AND (CASE WHEN ${sql.raw(sibRef)}.pay_to ~* '^0x' THEN lower(${sql.raw(sibRef)}.pay_to) ELSE ${sql.raw(sibRef)}.pay_to END)
      = (CASE WHEN ${sql.raw(epRef)}.pay_to ~* '^0x' THEN lower(${sql.raw(epRef)}.pay_to) ELSE ${sql.raw(epRef)}.pay_to END)
    AND ${sql.raw(sibRef)}.id <> ${sql.raw(epRef)}.id
  `;
}