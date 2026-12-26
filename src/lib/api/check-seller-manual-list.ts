// ============================================================
// 共有 check キャッシュの「後」に、呼び手ごとに名簿を1回だけ当てる。
// ============================================================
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
import { SITE } from "@/lib/mcp/text";

const RECORD_PATH = `${SITE}/observatory/e/`;

export type SiblingListWallet = { record_url: string; wallet: string };
export type AlternativeListWallet = { resourceUrl: string; wallet: string };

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

/** 中立な bundle の組み立て時に、代替候補の受取先を1回だけ集める（応答には載せない）。 */
export async function collectAlternativeListWallets(
  deps: CheckSellerDeps,
  alternatives: ReadonlyArray<{ resourceUrl: string; network: string | null }>,
): Promise<AlternativeListWallet[]> {
  const rows: AlternativeListWallet[] = [];
  for (const alt of alternatives) {
    const resolved = deps.resolveForRoute
      ? (await deps.resolveForRoute(alt.resourceUrl, alt.network ? { network: alt.network } : {})).result
      : await deps.resolve(alt.resourceUrl, alt.network ? { network: alt.network } : {});
    const address = resolved.resource?.payee_id ? parsePartyId(resolved.resource.payee_id)?.address ?? null : null;
    const wallet = ethereumWalletForManualList(address);
    if (wallet) rows.push({ resourceUrl: alt.resourceUrl, wallet });
  }
  return rows;
}

function blockOutputWithoutDecide(out: CheckSellerOutput): CheckSellerOutput {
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
  return {
    ...out,
    recommendation: "BLOCK",
    reason_codes,
    reasons,
    next_action,
    ...(nextFields.next_step !== undefined ? { next_step: nextFields.next_step } : {}),
    spending_halted: out.spending_halted,
    verified_pay_to_by_network: out.not_in_catalog ? [] : out.verified_pay_to_by_network,
  } as unknown as CheckSellerOutput;
}

export async function patchSameResourceListings(
  deps: CheckSellerDeps,
  out: CheckSellerOutput,
  siblingWallets: readonly SiblingListWallet[],
  session?: ManualListLookupSession,
): Promise<CheckSellerOutput> {
  if (siblingWallets.length === 0 || !out.same_resource_listings?.length) return out;
  const listSession = session ?? deps.manualListSession ?? new ManualListLookupSession();
  const wallets = siblingWallets.map((row) => row.wallet);
  await listSession.ensurePolicies(deps.apiKeyId, wallets);
  const blocked = new Set<string>();
  for (const row of siblingWallets) {
    if (await listSession.isSellerBlacklisted(deps.apiKeyId, [row.wallet])) blocked.add(row.record_url);
  }
  if (blocked.size === 0) return out;
  return {
    ...out,
    same_resource_listings: out.same_resource_listings.map((row) =>
      blocked.has(row.record_url) ? { ...row, recommendation: "BLOCK" } : row,
    ),
  };
}

type AltRow = { resourceUrl: string; network: string | null };

export async function dropListedAlternatives<T extends AltRow>(
  deps: CheckSellerDeps,
  alternatives: readonly T[],
  alternativeListWallets: readonly AlternativeListWallet[],
  session?: ManualListLookupSession,
): Promise<T[]> {
  if (alternatives.length === 0) return [...alternatives];
  const listSession = session ?? deps.manualListSession ?? new ManualListLookupSession();
  const walletByUrl = new Map(alternativeListWallets.map((row) => [row.resourceUrl, row.wallet]));
  for (const alt of alternatives) {
    if (walletByUrl.has(alt.resourceUrl)) continue;
    const resolved = deps.resolveForRoute
      ? (await deps.resolveForRoute(alt.resourceUrl, alt.network ? { network: alt.network } : {})).result
      : await deps.resolve(alt.resourceUrl, alt.network ? { network: alt.network } : {});
    const address = resolved.resource?.payee_id ? parsePartyId(resolved.resource.payee_id)?.address ?? null : null;
    const wallet = ethereumWalletForManualList(address);
    if (wallet) walletByUrl.set(alt.resourceUrl, wallet);
  }
  const wallets = [...new Set(walletByUrl.values())];
  await listSession.ensurePolicies(deps.apiKeyId, wallets);
  const kept: T[] = [];
  for (const alt of alternatives) {
    const wallet = walletByUrl.get(alt.resourceUrl);
    if (!wallet) continue;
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
  const embeddedWallets = [
    ...siblingWallets.map((row) => row.wallet),
    ...alternativeListWallets.map((row) => row.wallet),
  ];
  if (embeddedWallets.length > 0) {
    await session.ensurePolicies(deps.apiKeyId, embeddedWallets);
  }
  let result = await patchSameResourceListings(deps, out, siblingWallets, session);
  const alts = await dropListedAlternatives(deps, result.alternatives ?? [], alternativeListWallets, session);
  if (alts.length !== (result.alternatives ?? []).length) {
    result = { ...result, alternatives: alts };
  }
  return result;
}

export type ApplyManualListEmbedded = {
  siblingWallets?: readonly SiblingListWallet[];
  alternativeListWallets?: readonly AlternativeListWallet[];
};

/** 中立な check 本文に、呼び手の名簿を当てる（共有キャッシュの外）。 */
export async function applyManualListToCheckSellerOutput(
  deps: CheckSellerDeps,
  input: { url: string; method?: string; observatoryId?: string; network?: string },
  out: CheckSellerOutput,
  listWallets: readonly string[],
  timing?: CheckSellerCacheTiming,
  embedded: ApplyManualListEmbedded = {},
): Promise<CheckSellerOutput> {
  const siblingWallets = embedded.siblingWallets ?? [];
  const alternativeListWallets = embedded.alternativeListWallets ?? [];
  const extra = deps.extraManualListWallets ?? [];
  const session = deps.manualListSession ?? new ManualListLookupSession();

  let base = out;
  if (out.recommendation === null || out.not_in_catalog) {
    if (extra.length !== 0 && (await session.isSellerBlacklisted(deps.apiKeyId, extra))) {
      base = blockOutputWithoutDecide(out);
    }
  } else {
    const wallets = [...listWallets, ...extra];
    if (wallets.length > 0 && (await session.isSellerBlacklisted(deps.apiKeyId, wallets))) {
      const { checkSellerBundle } = await import("@/lib/mcp/tools");
      const blocked = await checkSellerBundle(
        { ...deps, checkSellerOperatorBlacklist: true },
        input,
        timing,
      );
      base = blocked.seller;
    }
  }
  return applyEmbeddedManualList(deps, base, siblingWallets, alternativeListWallets, session);
}