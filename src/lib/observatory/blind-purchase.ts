// ============================================================
// 盲検購入（Integrity 1.3 PR2）— いつ・どの財布・どの UA で買うか。
// 旗と鍵が無い、または日付の関門より前なら、従来どおり main 財布 + vet402 UA。
// ============================================================
import { createHash, randomBytes } from "node:crypto";
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { INTEGRITY_1_3_RELEASE, integrity13ActiveAt, type Integrity13Release } from "@/lib/decision/rules-version";
import { isAutomatedAccessProhibited } from "@/lib/observatory/automated-access";
import type { getDb } from "@/lib/db/client";

export const BLIND_PURCHASES_FLAG_ENV = "BLIND_PURCHASES_ENABLED";
export const HIDDEN_SAMPLE_SHARE_ENV = "HIDDEN_SAMPLE_SHARE";
export const HIDDEN_WALLET_ROTATION_DAYS_ENV = "HIDDEN_WALLET_ROTATION_DAYS";
export const BLIND_WALLET_KEY_ENV = "OBSERVATORY_BLIND_WALLET_PRIVATE_KEY";

/** 公開の vet402 UA（盲検では使わない）。 */
export const VET402_L1_USER_AGENT =
  "vet402-observatory-l1/1.0 (+https://vet402.com/observatory/methodology)";

/** 盲検購入の HTTP User-Agent（一般的なブラウザ風・vet402 を名乗らない）。 */
export const BLIND_L1_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0";

const BASE_NETWORKS = new Set(["eip155:8453", "base"]);

export function blindPurchasesFlagEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env[BLIND_PURCHASES_FLAG_ENV]?.trim().toLowerCase() === "true";
}

export function hiddenSampleShare(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env[HIDDEN_SAMPLE_SHARE_ENV]?.trim();
  if (!raw) return 0;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0 || n > 1) return 0;
  return n;
}

export function hiddenWalletRotationDays(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env[HIDDEN_WALLET_ROTATION_DAYS_ENV]?.trim();
  const n = raw ? Number(raw) : 30;
  if (!Number.isFinite(n) || n < 1) return 30;
  return Math.floor(n);
}

export function normalizeObservatoryPrivateKey(raw: string): `0x${string}` | null {
  const t = raw.trim();
  const pk = t.startsWith("0x") ? t : t ? `0x${t}` : "";
  return /^0x[0-9a-fA-F]{64}$/.test(pk) ? (pk as `0x${string}`) : null;
}

export function loadBlindWalletAccount(env: NodeJS.ProcessEnv = process.env): PrivateKeyAccount | null {
  const pk = normalizeObservatoryPrivateKey(env[BLIND_WALLET_KEY_ENV]?.trim() ?? "");
  return pk ? privateKeyToAccount(pk) : null;
}

export function blindPurchasesDateGateOpen(
  now: Date = new Date(),
  release: Integrity13Release | null = INTEGRITY_1_3_RELEASE,
): boolean {
  return integrity13ActiveAt(now, release);
}

/** 盲検の基礎条件（出品・ネットワークは呼び手が足す）。 */
export function blindPurchasesBaseEligible(
  env: NodeJS.ProcessEnv = process.env,
  now: Date = new Date(),
  release: Integrity13Release | null = INTEGRITY_1_3_RELEASE,
): boolean {
  if (!blindPurchasesFlagEnabled(env)) return false;
  if (!blindPurchasesDateGateOpen(now, release)) return false;
  if (hiddenSampleShare(env) <= 0) return false;
  if (!loadBlindWalletAccount(env)) return false;
  return true;
}

export function blindSampleHit(share: number, entropy: Buffer = randomBytes(4)): boolean {
  if (share <= 0) return false;
  if (share >= 1) return true;
  const r = entropy.readUInt32BE(0) / 0x1_0000_0000;
  return r < share;
}

export function blindUntilFrom(now: Date, rotationDays: number): Date {
  return new Date(now.getTime() + rotationDays * 86_400_000);
}

export function newBlindSalt(): string {
  return createHash("sha256").update(randomBytes(32)).digest("hex");
}

export function isBaseEvmPurchaseNetwork(network: string | null | undefined): boolean {
  return typeof network === "string" && BASE_NETWORKS.has(network);
}

/**
 * 売り手の依頼（candidate.sellerRequest）と有料の優先測り直しは盲検の標本に入れない。
 * 普通の巡回は入れる。週次 plan-weekly も sellerRequest があるので入れない。
 * 週次の接頭辞だけが付き sellerRequest が無い候補は、従来どおり入れてよい。
 */
export function l1CandidateMayEnterBlindSample(input: {
  sellerRequest?: unknown;
  priorityRetestId?: string | null;
  coverage?: boolean;
  weeklyRequestPrefix: string;
}): boolean {
  if (input.sellerRequest || input.coverage) return false;
  const id = input.priorityRetestId;
  if (!id) return true;
  return id.startsWith(input.weeklyRequestPrefix);
}

export type BlindPurchasePlan = {
  blind: boolean;
  blindUntil: Date | null;
  blindSalt: string | null;
  signAccount: PrivateKeyAccount;
  payerLabel: string;
  userAgent: string;
};

export async function resolveBlindPurchasePlan(input: {
  db: NonNullable<ReturnType<typeof getDb>>;
  endpointId: string;
  defaultAccount: PrivateKeyAccount;
  acceptNetwork: string | null;
  env?: NodeJS.ProcessEnv;
  now?: Date;
  sampleEntropy?: Buffer;
  /** 試験用。真偽を渡すと DB を読まない。 */
  automatedAccessProhibited?: boolean;
  /** 試験用。発効日の門。 */
  integrity13Release?: Integrity13Release | null;
}): Promise<BlindPurchasePlan> {
  const env = input.env ?? process.env;
  const now = input.now ?? new Date();
  const defaultPayer = input.defaultAccount.address.toLowerCase();
  const base: BlindPurchasePlan = {
    blind: false,
    blindUntil: null,
    blindSalt: null,
    signAccount: input.defaultAccount,
    payerLabel: defaultPayer,
    userAgent: VET402_L1_USER_AGENT,
  };
  const release = input.integrity13Release ?? INTEGRITY_1_3_RELEASE;
  if (!blindPurchasesBaseEligible(env, now, release)) return base;
  if (!isBaseEvmPurchaseNetwork(input.acceptNetwork)) return base;
  const accessProhibited =
    typeof input.automatedAccessProhibited === "boolean"
      ? input.automatedAccessProhibited
      : await isAutomatedAccessProhibited(input.db, input.endpointId);
  if (accessProhibited) return base;
  const share = hiddenSampleShare(env);
  if (!blindSampleHit(share, input.sampleEntropy)) return base;
  const blindAccount = loadBlindWalletAccount(env);
  if (!blindAccount) return base;
  const rotationDays = hiddenWalletRotationDays(env);
  return {
    blind: true,
    blindUntil: blindUntilFrom(now, rotationDays),
    blindSalt: newBlindSalt(),
    signAccount: blindAccount,
    payerLabel: blindAccount.address.toLowerCase(),
    userAgent: BLIND_L1_USER_AGENT,
  };
}