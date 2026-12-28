// ============================================================
// 共有 check キャッシュの「後」に、呼び手ごとに名簿を1回だけ当てる。
// ============================================================
import { NO_RECORD_STEP } from "@/lib/decision/verdict-next-step";
import type { CheckSellerOutput } from "@/lib/mcp/schemas";
import type { CheckSellerDeps } from "@/lib/mcp/check-seller-deps";
import type { CheckSellerCacheTiming } from "@/lib/api/check-seller-miss-timing";
import { explainReasons } from "@/lib/decision/reason-explain";
import { checkSellerNextFields } from "@/lib/mcp/check-seller-next";
import {
  ethereumWalletForManualList,
  ManualListLookupSession,
} from "@/lib/decision/manual-list-enforce";
import { parsePartyId } from "@/lib/ids/canonical";
import { alternativeListKey } from "@/lib/alternatives/pick";
import { SITE } from "@/lib/mcp/text";
import { otherMethodNextStep } from "@/lib/resolve/related-listings";

const RECORD_PATH = `${SITE}/observatory/e/`;

export type SiblingListWallet = { record_url: string; wallet: string };
export type AlternativeListWallet = { resourceUrl: string; network: string | null; wallet: string };

export function observatoryIdFromRecordUrl(recordUrl: string | null): string | null {
  if (!recordUrl || !recordUrl.startsWith(RECORD_PATH)) return null;
  const id = recordUrl.slice(RECORD_PATH.length);
  return id.length > 0 ? id : null;
}

export function siblingWalletOf(row: {
  ref: { payee_id: string | null; observatory_id: string };
  network: string | null;
}): SiblingListWallet | null {
  const address = row.ref.payee_id ? parsePartyId(row.ref.payee_id)?.address ?? null : null;
  const wallet = ethereumWalletForManualList(address);
  if (!wallet) return null;
  return { record_url: `${RECORD_PATH}${row.ref.observatory_id}`, wallet };
}

export function alternativeListWalletsFromPicks(
  picks: ReadonlyArray<{ resourceUrl: string; network: string | null; payTo: string | null }>,
): AlternativeListWallet[] {
  const out: AlternativeListWallet[] = [];
  for (const pick of picks) {
    const wallet = ethereumWalletForManualList(pick.payTo);
    if (!wallet) continue;
    out.push({ resourceUrl: pick.resourceUrl, network: pick.network, wallet });
  }
  return out;
}

export function blockOutputWithoutDecide(out: CheckSellerOutput): CheckSellerOutput {
  const reason_codes = [
    "operator_blacklist",
    ...out.reason_codes.filter((code) => code !== "operator_blacklist"),
  ];
  const reasons = explainReasons({
    codes: reason_codes,
    role: "payer",
    basis: null,
    observatoryId: "",
    verifiedTerms: null,
    l2: null,
    l2PurchaseId: null,
  });
  const scoreBlockedNext = {
    action_kind: "abort" as const,
    mcp_tool: null,
    mcp_args: null,
    sdk_call: null,
    protect_recommended: false,
    reason_code: "score_blocked" as const,
  };
  const nextFields = checkSellerNextFields({
    recommendation: "BLOCK",
    notInCatalog: false,
    url: out.canonical_url ?? "",
    protectSupported: false,
    legacyNext: null,
  });
  const next_action =
    nextFields.next_action !== null && typeof nextFields.next_action === "object"
      ? nextFields.next_action
      : scoreBlockedNext;
  const blocked = {
    ...out,
    recommendation: "BLOCK" as const,
    reason_codes,
    reasons,
    next_action,
    ...(nextFields.next_step !== undefined ? { next_step: nextFields.next_step } : {}),
    verified_pay_to_by_network: out.not_in_catalog ? [] : out.verified_pay_to_by_network,
  };
  return blocked as unknown as CheckSellerOutput;
}

export async function patchSameResourceListings(
  deps: CheckSellerDeps,
  out: CheckSellerOutput,
  siblingWallets: readonly SiblingListWallet[],
  session?: ManualListLookupSession,
): Promise<CheckSellerOutput> {
  if (siblingWallets.length === 0) return out;
  const listSession = session ?? deps.manualListSession ?? new ManualListLookupSession();
  const blocked = new Set<string>();
  for (const row of siblingWallets) {
    if (await listSession.isSellerBlacklisted(deps.apiKeyId, [row.wallet])) blocked.add(row.record_url);
  }
  if (blocked.size === 0) return out;
  // 名簿で止めた相手は、近い出品としても次の一手としても勧めない。
  const related = (out.related_listings ?? []).filter((row) => !blocked.has(row.record_url));
  const fromRelated =
    out.not_in_catalog && typeof out.next_action === "string" && out.next_action === otherMethodNextStep(out.related_listings);
  return {
    ...out,
    related_listings: related,
    ...(fromRelated ? { next_action: otherMethodNextStep(related) ?? NO_RECORD_STEP } : {}),
    same_resource_listings: (out.same_resource_listings ?? []).map((row) =>
      blocked.has(row.record_url) ? { ...row, recommendation: "BLOCK" } : row,
    ),
  };
}

type AltRow = { resourceUrl: string; network: string | null };

export async function filterListedAlternatives<T extends AltRow>(
  deps: CheckSellerDeps,
  alternatives: readonly T[],
  walletsByKey: ReadonlyMap<string, string>,
  session?: ManualListLookupSession,
): Promise<T[]> {
  if (alternatives.length === 0) return [...alternatives];
  const listSession = session ?? deps.manualListSession ?? new ManualListLookupSession();
  const kept: T[] = [];
  for (const alt of alternatives) {
    const wallet = walletsByKey.get(alternativeListKey(alt.resourceUrl, alt.network));
    if (!wallet) {
      kept.push(alt);
      continue;
    }
    if (await listSession.isSellerBlacklisted(deps.apiKeyId, [wallet])) continue;
    kept.push(alt);
  }
  return kept;
}

async function applyEmbeddedManualList(
  deps: CheckSellerDeps,
  out: CheckSellerOutput,
  siblingWallets: readonly SiblingListWallet[],
  alternativeListWallets: readonly AlternativeListWallet[],
  session: ManualListLookupSession,
): Promise<CheckSellerOutput> {
  let result = await patchSameResourceListings(deps, out, siblingWallets, session);
  const walletsByKey = new Map(
    alternativeListWallets.map((row) => [alternativeListKey(row.resourceUrl, row.network), row.wallet]),
  );
  const alts = await filterListedAlternatives(deps, result.alternatives ?? [], walletsByKey, session);
  if (alts.length !== (result.alternatives ?? []).length) {
    result = { ...result, alternatives: alts };
  }
  return result;
}

export type ApplyManualListEmbedded = {
  siblingWallets?: readonly SiblingListWallet[];
  alternativeListWallets?: readonly AlternativeListWallet[];
};

export type RerunCheckSellerForManualList = (
  deps: CheckSellerDeps,
  input: { url: string; method?: string; observatoryId?: string; network?: string },
  timing?: CheckSellerCacheTiming,
) => Promise<{
  seller: CheckSellerOutput;
  listWallets: readonly string[];
  siblingWallets: readonly SiblingListWallet[];
  alternativeListWallets: readonly AlternativeListWallet[];
}>;

/** 中立な check 本文に、呼び手の名簿を当てる（共有キャッシュの外）。 */
export async function applyManualListToCheckSellerOutput(
  deps: CheckSellerDeps,
  input: { url: string; method?: string; observatoryId?: string; network?: string },
  out: CheckSellerOutput,
  listWallets: readonly string[],
  timing: CheckSellerCacheTiming | undefined,
  rerunForBlacklist: RerunCheckSellerForManualList,
  embedded: ApplyManualListEmbedded = {},
): Promise<CheckSellerOutput> {
  let siblingWallets = embedded.siblingWallets ?? [];
  let alternativeListWallets = embedded.alternativeListWallets ?? [];
  const extra = deps.extraManualListWallets ?? [];
  const session = deps.manualListSession ?? new ManualListLookupSession();

  let base = out;
  if (out.recommendation === null || out.not_in_catalog) {
    const warmupWallets = [...listWallets, ...extra, ...siblingWallets.map((row) => row.wallet), ...alternativeListWallets.map((row) => row.wallet)];
    if (warmupWallets.length > 0) await session.ensurePolicies(deps.apiKeyId, warmupWallets);
    if (extra.length !== 0 && (await session.isSellerBlacklisted(deps.apiKeyId, extra))) {
      base = blockOutputWithoutDecide(out);
    }
  } else {
    const warmupWallets = [
      ...listWallets,
      ...extra,
      ...siblingWallets.map((row) => row.wallet),
      ...alternativeListWallets.map((row) => row.wallet),
    ];
    if (warmupWallets.length > 0) await session.ensurePolicies(deps.apiKeyId, warmupWallets);
    const wallets = [...listWallets, ...extra];
    if (wallets.length > 0 && (await session.isSellerBlacklisted(deps.apiKeyId, wallets))) {
      const blocked = await rerunForBlacklist(
        { ...deps, checkSellerOperatorBlacklist: true },
        input,
        timing,
      );
      base = blocked.seller;
      siblingWallets = blocked.siblingWallets;
      alternativeListWallets = blocked.alternativeListWallets;
      const embeddedWallets = [
        ...siblingWallets.map((row) => row.wallet),
        ...alternativeListWallets.map((row) => row.wallet),
      ];
      if (embeddedWallets.length > 0) await session.ensurePolicies(deps.apiKeyId, embeddedWallets);
    }
  }
  return applyEmbeddedManualList(deps, base, siblingWallets, alternativeListWallets, session);
}