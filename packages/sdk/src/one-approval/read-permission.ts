import type { PermissionShortfall, ReadPermissionResult, ValidatedOneApprovalTerms } from "./types.js";

export type AllowanceReadResult =
  | { ok: true; amount: bigint; expiration: bigint; nonce: bigint }
  | { ok: false };

export type PermissionReaders = {
  readPermit2Allowance: (
    owner: `0x${string}`,
    token: `0x${string}`,
    spender: `0x${string}`,
  ) => Promise<AllowanceReadResult>;
  readErc20AllowanceToPermit2: (owner: `0x${string}`, token: `0x${string}`) => Promise<
    { ok: true; amount: bigint } | { ok: false }
  >;
  readOwnerBalance: (owner: `0x${string}`, token: `0x${string}`) => Promise<
    { ok: true; amount: bigint } | { ok: false }
  >;
};

export type ReadPermissionInput = {
  terms: ValidatedOneApprovalTerms;
  neededUnits: bigint;
  nowMs: number;
  readers: PermissionReaders;
};

function permit2Remaining(amount: bigint, expiration: bigint, nowMs: number): bigint {
  const expMs = Number(expiration) * 1000;
  if (nowMs >= expMs) return 0n;
  return amount;
}

function firstShortfall(
  needed: bigint,
  balance: bigint,
  erc20Allowance: bigint,
  permit2Amount: bigint,
  permit2Expiration: bigint,
  nowMs: number,
): PermissionShortfall | null {
  if (balance < needed) return "owner_balance";
  if (erc20Allowance < needed) return "erc20_approve_permit2";
  const remaining = permit2Remaining(permit2Amount, permit2Expiration, nowMs);
  if (remaining < needed) return "permit2_allowance";
  return null;
}

export async function readPermission(input: ReadPermissionInput): Promise<ReadPermissionResult> {
  const { terms, neededUnits, nowMs, readers } = input;
  if (!Number.isSafeInteger(nowMs) || neededUnits <= 0n) return { status: "unknown" };
  // A reader that throws is a read that failed.
  const read = <T extends { ok: boolean }>(fn: () => Promise<T>): Promise<T | { ok: false }> =>
    Promise.resolve().then(fn).catch(() => ({ ok: false as const }));
  const [balanceRes, erc20Res, permit2Res] = await Promise.all([
    read(() => readers.readOwnerBalance(terms.owner, terms.token)),
    read(() => readers.readErc20AllowanceToPermit2(terms.owner, terms.token)),
    read(() => readers.readPermit2Allowance(terms.owner, terms.token, terms.spender)),
  ]);
  if (!balanceRes.ok || !erc20Res.ok || !permit2Res.ok) return { status: "unknown" };

  const permit2Rem = permit2Remaining(permit2Res.amount, permit2Res.expiration, nowMs);
  const usable = [balanceRes.amount, erc20Res.amount, permit2Rem].reduce((a, b) => (a < b ? a : b));
  const shortfall = firstShortfall(
    neededUnits,
    balanceRes.amount,
    erc20Res.amount,
    permit2Res.amount,
    permit2Res.expiration,
    nowMs,
  );
  return { status: "ok", usableUnits: usable, shortfall };
}
