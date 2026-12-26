// ============================================================
// 判定への手動名簿（WL/BL）の適用。読みは1か所にまとめ、1要求内で同じ受取先を二度引かない。
// 共有キャッシュには名簿なしの判定だけ載せ、当たったときだけ operatorBlacklist: true で decide を通し直す。
// ============================================================
import type { DecideRequest } from "@/lib/decision/decide";
import type { DecisionResult } from "@/lib/decision/decide";
import type { EndpointRef } from "@/lib/resolve/lookup";
import type { SellerFacts } from "@/lib/decision/types";
import { parsePartyId } from "@/lib/ids/canonical";
import {
  lookupManualListPoliciesBatch,
  lookupManualListPolicy,
  type ManualListPolicy,
} from "@/lib/db/customer-lists";

const NONE: ManualListPolicy = { effective: "none", visible: "none", isGlobal: false };

/** 名簿照合に使うのは 0x の EVM 住所だけ（decision route と同じ）。 */
export function ethereumWalletForManualList(wallet: string | null | undefined): string | null {
  if (!wallet || !wallet.startsWith("0x")) return null;
  return wallet.toLowerCase();
}

function addWallet(set: Set<string>, wallet: string | null | undefined): void {
  const normalized = ethereumWalletForManualList(wallet);
  if (normalized) set.add(normalized);
}

/** 売り手の受取先（payee_id・確かめた pay_to・facts.payees・catalog_pay_to）を集める。 */
export function sellerWalletsForManualList(
  resource: Pick<EndpointRef, "payee_id">,
  decision: DecisionResult,
): string[] {
  const wallets = new Set<string>();
  const payeeAddr = resource.payee_id ? parsePartyId(resource.payee_id)?.address ?? null : null;
  addWallet(wallets, payeeAddr);
  addWallet(wallets, decision.catalog_pay_to ?? null);

  const vt = decision.verified_terms;
  if (vt && typeof vt === "object" && vt !== null && "pay_to" in vt) {
    const payTo = (vt as { pay_to?: unknown }).pay_to;
    if (typeof payTo === "string") addWallet(wallets, payTo);
  }

  for (const row of decision.verified_pay_to_by_network ?? []) {
    if (row && typeof row === "object" && "pay_to" in row) {
      const payTo = (row as { pay_to?: unknown }).pay_to;
      if (typeof payTo === "string") addWallet(wallets, payTo);
    }
  }

  const facts = decision.facts as SellerFacts;
  if (Array.isArray(facts.payees)) {
    for (const p of facts.payees) {
      if (typeof p !== "string") continue;
      const parsed = parsePartyId(p);
      addWallet(wallets, parsed?.address ?? p);
    }
  }

  return [...wallets];
}

/** 控えに載せる名簿照合用の受取先（decide の確かめた pay_to と pay_to_flags）。 */
export function listWalletsForCatalogSeller(
  resource: Pick<EndpointRef, "payee_id">,
  decision: DecisionResult,
  seller: { pay_to_flags?: ReadonlyArray<{ pay_to?: string | null }> },
): string[] {
  const wallets = new Set(sellerWalletsForManualList(resource, decision));
  for (const row of seller.pay_to_flags ?? []) {
    addWallet(wallets, row?.pay_to ?? null);
  }
  return [...wallets];
}

export class ManualListLookupSession {
  private readonly cached = new Map<string, ManualListPolicy>();

  private cacheKey(apiKeyId: string | undefined, wallet: string): string {
    return `${apiKeyId ?? "-"}\0${wallet}`;
  }

  /** まだ読んでいない受取先を1回の問い合わせでまとめて引く。 */
  async ensurePolicies(apiKeyId: string | undefined, wallets: readonly string[]): Promise<void> {
    const pending: string[] = [];
    for (const raw of wallets) {
      const w = ethereumWalletForManualList(raw);
      if (!w) continue;
      const k = this.cacheKey(apiKeyId, w);
      if (!this.cached.has(k)) pending.push(w);
    }
    if (pending.length === 0) return;
    const batch = await lookupManualListPoliciesBatch(apiKeyId, pending);
    for (const w of pending) {
      const k = this.cacheKey(apiKeyId, w);
      this.cached.set(k, batch.get(w) ?? NONE);
    }
  }

  async policyFor(apiKeyId: string | undefined, wallet: string | null | undefined): Promise<ManualListPolicy> {
    const w = ethereumWalletForManualList(wallet);
    if (!w) return NONE;
    await this.ensurePolicies(apiKeyId, [w]);
    return this.cached.get(this.cacheKey(apiKeyId, w)) ?? NONE;
  }

  /** 試験で名簿を差し込む（本番では使わない）。 */
  seedPolicyForTest(apiKeyId: string | undefined, wallet: string, policy: ManualListPolicy): void {
    const w = ethereumWalletForManualList(wallet);
    if (!w) return;
    this.cached.set(this.cacheKey(apiKeyId, w), policy);
  }

  async isSellerBlacklisted(
    apiKeyId: string | undefined,
    wallets: readonly string[],
  ): Promise<boolean> {
    await this.ensurePolicies(apiKeyId, wallets);
    for (const raw of wallets) {
      const w = ethereumWalletForManualList(raw);
      if (!w) continue;
      const policy = this.cached.get(this.cacheKey(apiKeyId, w));
      if (policy?.effective === "blacklist") return true;
    }
    return false;
  }
}

export async function operatorBlacklistForWallet(
  apiKeyId: string | undefined,
  wallet: string | null | undefined,
  session?: ManualListLookupSession,
): Promise<boolean> {
  const s = session ?? new ManualListLookupSession();
  const policy = await s.policyFor(apiKeyId, wallet);
  return policy.effective === "blacklist";
}

/** @deprecated Prefer ManualListLookupSession */
export async function lookupOperatorBlacklistFlag(
  apiKeyId: string | undefined,
  wallet: string | null | undefined,
  session?: ManualListLookupSession,
): Promise<boolean> {
  return operatorBlacklistForWallet(apiKeyId, wallet, session);
}

type PayerDecideBase = Extract<DecideRequest, { role: "payer" }>;
type PayeeDecideInput = {
  role: "payee";
  observatoryId: string;
  payerId: string;
  callerMaterial?: string | null;
  missTiming?: DecideRequest extends { missTiming?: infer M } ? M : never;
};

/** 名簿なしで decide し、当たったら operatorBlacklist: true で通し直す（キャッシュ鍵は decide 内で分かれる）。 */
export async function decidePayerWithManualList(
  decide: (req: DecideRequest) => Promise<DecisionResult | null>,
  req: Omit<PayerDecideBase, "operatorBlacklist">,
  listContext: {
    apiKeyId: string | undefined;
    resource: Pick<EndpointRef, "payee_id">;
    session?: ManualListLookupSession;
  },
): Promise<DecisionResult | null> {
  const withoutList: PayerDecideBase = { ...req, operatorBlacklist: false };
  let result = await decide(withoutList);
  if (!result) return null;
  const session = listContext.session ?? new ManualListLookupSession();
  const wallets = sellerWalletsForManualList(listContext.resource, result);
  if (!(await session.isSellerBlacklisted(listContext.apiKeyId, wallets))) return result;
  result = await decide({ ...withoutList, operatorBlacklist: true });
  return result;
}

/** payee role 用。売り手の受取先と買い手の財布の両方を見る。 */
export async function decidePayeeWithManualList(
  decide: (req: DecideRequest) => Promise<DecisionResult | null>,
  req: PayeeDecideInput,
  listContext: {
    apiKeyId: string | undefined;
    payerWallet: string | null;
    resource: Pick<EndpointRef, "payee_id">;
    session?: ManualListLookupSession;
  },
): Promise<DecisionResult | null> {
  const withoutList: Extract<DecideRequest, { role: "payee" }> = { ...req, operatorBlacklist: false };
  const result = await decide(withoutList);
  if (!result) return null;
  const session = listContext.session ?? new ManualListLookupSession();
  const wallets = sellerWalletsForManualList(listContext.resource, result);
  const payerWallet = ethereumWalletForManualList(listContext.payerWallet);
  if (payerWallet) wallets.push(payerWallet);
  if (!(await session.isSellerBlacklisted(listContext.apiKeyId, wallets))) return result;
  return decide({ ...withoutList, operatorBlacklist: true });
}

/** 共有キャッシュの戻りに対して、当たったときだけ operatorBlacklist: true で decide を通し直す。 */
export async function applyManualListAfterCache(
  deps: { decide: (req: DecideRequest) => Promise<DecisionResult | null>; apiKeyId?: string; manualListSession?: ManualListLookupSession },
  resource: Pick<EndpointRef, "payee_id">,
  decideReq: DecideRequest,
  decision: DecisionResult | null,
  session?: ManualListLookupSession,
  extraWallets: readonly string[] = [],
  walletsOverride?: readonly string[],
): Promise<DecisionResult | null> {
  if (!decision) return decision;
  const listSession = session ?? deps.manualListSession ?? new ManualListLookupSession();
  const wallets =
    walletsOverride !== undefined
      ? [...walletsOverride]
      : [...sellerWalletsForManualList(resource, decision), ...extraWallets];
  if (!(await listSession.isSellerBlacklisted(deps.apiKeyId, wallets))) return decision;
  return deps.decide({ ...decideReq, operatorBlacklist: true });
}

/** batch 用。中立な判定が揃ったあと、名簿を1回の ensure で引いてから通し直す。 */
export async function redecideBlocked(
  apiKeyId: string | undefined,
  session: ManualListLookupSession,
  items: ReadonlyArray<{
    resource: Pick<EndpointRef, "payee_id">;
    decideReq: DecideRequest;
    decision: DecisionResult | null;
  }>,
  decide: (req: DecideRequest) => Promise<DecisionResult | null>,
): Promise<Array<DecisionResult | null>> {
  const perItem: string[][] = [];
  const all: string[] = [];
  for (const item of items) {
    const wallets = item.decision ? sellerWalletsForManualList(item.resource, item.decision) : [];
    perItem.push(wallets);
    all.push(...wallets);
  }
  await session.ensurePolicies(apiKeyId, all);
  const out: Array<DecisionResult | null> = [];
  for (let i = 0; i < items.length; i++) {
    const item = items[i]!;
    if (!item.decision || !(await session.isSellerBlacklisted(apiKeyId, perItem[i]!))) {
      out.push(item.decision);
      continue;
    }
    out.push(await decide({ ...item.decideReq, operatorBlacklist: true }));
  }
  return out;
}

/** 単体 wallet の照合（presign の accept.pay_to など）。 */
export async function isPayToOperatorBlacklisted(
  apiKeyId: string | undefined,
  payTo: string | null | undefined,
  session?: ManualListLookupSession,
): Promise<boolean> {
  const w = ethereumWalletForManualList(payTo);
  if (!w) return false;
  return operatorBlacklistForWallet(apiKeyId, w, session);
}

export { lookupManualListPolicy };