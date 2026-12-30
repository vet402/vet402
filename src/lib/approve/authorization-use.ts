// ============================================================
// 承認払いの署名がまだ使えるかを、チェーンで読んで決める（ワンストップ S1・2026-12-23）。読むだけで、送信も署名もしない。
//
// 支払いヘッダは1回渡したら消すので、受け取り損ねた後に「もう一度承認を求めてよいか」は DB だけでは決まらない。
// 新しい承認を求めてよいのは unused_expired（未使用のまま、もう誰にも使えない）だけ。ほかは全部「払い直さない」側。
//
// validBefore は行に残っていない（ヘッダの中だけにあり、ヘッダは消える）。代わりに上限を使う:
//   署名の検証（verify-signature.ts）は validBefore を「検証した時刻 + 660 秒」以下に限り、approved_at はその検証の後に書く。
//   だから本当の validBefore は必ず approved_at + 660 秒以下。上限を過ぎていれば、本当の期限も過ぎている。
// 比べる時刻はサーバーの時計ではなくブロックの時刻（USDC が比べるのもブロックの時刻）。
// 状態と時刻は同じブロックで読む。期限の後に APPROVAL_EXPIRY_MARGIN_SEC 待つのは、浅い巻き戻しと時計の揺れの分。
// ============================================================
import { parseAbi, type Hex } from "viem";
import type { getPublicClient } from "@/lib/chain/client";
import { approvalChainClient } from "./chain-client";
import { APPROVAL_AUTH_VALID_BEFORE_SEC } from "./constants";
import { APPROVAL_BASE, approvalChainForAsset, type ApprovalChain } from "./networks";
import type { ApprovalRow } from "./store";

/** 署名の検証が通す validBefore の最大（検証した時刻からの秒）。tests/approve-next-action.test.ts が検証側と突き合わせる。 */
export const APPROVAL_LATEST_VALID_BEFORE_SEC = APPROVAL_AUTH_VALID_BEFORE_SEC + 60;
export const APPROVAL_EXPIRY_MARGIN_SEC = 60;
const MIN_WAIT_SEC = 5;

/** null は「読めなかった」。used は使用済みか取り消し済み（どちらも同じ署名は二度と使えない）。 */
export type AuthorizationRead = { used: boolean; blockTimestamp: number } | null;
export type AuthorizationReader = (input: { payer: Hex; nonce: Hex; chain: ApprovalChain }) => Promise<AuthorizationRead>;

export type ApprovalAuthorizationUse =
  | { kind: "used" }
  | { kind: "unused_expired" }
  | { kind: "unused_live"; waitSeconds: number }
  | { kind: "unreadable" }
  | { kind: "record_incomplete" };

type AuthorizationRow = Pick<ApprovalRow, "network" | "asset" | "payerAddress" | "eip3009Nonce" | "approvedAt">;

/** チェーンを読むのに要る値。1つでも欠けるか、網と資産が表の1行に合わなければ null。 */
export function approvalAuthorizationKey(row: AuthorizationRow): { payer: Hex; nonce: Hex; chain: ApprovalChain; deadSec: number } | null {
  const chain = approvalChainForAsset(row);
  if (!chain) return null;
  if (!row.payerAddress || !/^0x[0-9a-fA-F]{40}$/.test(row.payerAddress)) return null;
  if (!row.eip3009Nonce || !/^0x[0-9a-fA-F]{64}$/.test(row.eip3009Nonce)) return null;
  const approvedMs = row.approvedAt?.getTime() ?? Number.NaN;
  if (!Number.isFinite(approvedMs)) return null;
  return {
    payer: row.payerAddress as Hex,
    nonce: row.eip3009Nonce as Hex,
    chain,
    deadSec: Math.ceil(approvedMs / 1000) + APPROVAL_LATEST_VALID_BEFORE_SEC + APPROVAL_EXPIRY_MARGIN_SEC,
  };
}

export function classifyApprovalAuthorization(row: AuthorizationRow, read: AuthorizationRead): ApprovalAuthorizationUse {
  const key = approvalAuthorizationKey(row);
  if (!key) return { kind: "record_incomplete" };
  if (!read || !Number.isFinite(read.blockTimestamp)) return { kind: "unreadable" };
  if (read.used) return { kind: "used" };
  if (read.blockTimestamp >= key.deadSec) return { kind: "unused_expired" };
  return { kind: "unused_live", waitSeconds: Math.max(MIN_WAIT_SEC, key.deadSec - read.blockTimestamp) };
}

const AUTHORIZATION_STATE_ABI = parseAbi(["function authorizationState(address authorizer, bytes32 nonce) view returns (bool)"]);

/**
 * 本番の読み手: 行の網の最新ブロックの時刻と、そのブロックでの、その網の USDC の authorizationState。
 * 読めない時は null か例外で、呼び手はどちらも unreadable にする（「使われていない」と読まない）。
 */
export async function readApprovalAuthorization(
  input: { payer: Hex; nonce: Hex; chain: ApprovalChain },
  client: ReturnType<typeof getPublicClient> = approvalChainClient(input.chain),
): Promise<AuthorizationRead> {
  const [chainId, block] = await Promise.all([client.getChainId(), client.getBlock({ blockTag: "latest" })]);
  // RPC の設定が別の網を指していたら、その網の「未使用」を答えにしない。
  if (chainId !== input.chain.chainId) return null;
  if (block.number == null) throw new Error("latest_block_without_number");
  const used = await client.readContract({
    address: input.chain.usdc as Hex,
    abi: AUTHORIZATION_STATE_ABI,
    functionName: "authorizationState",
    args: [input.payer, input.nonce],
    blockNumber: block.number,
  });
  if (typeof used !== "boolean") throw new Error("authorization_state_not_boolean");
  return { used, blockTimestamp: Number(block.timestamp) };
}

/** Base に決めた形。 */
export function readBaseAuthorization(input: { payer: Hex; nonce: Hex }, client?: ReturnType<typeof getPublicClient>): Promise<AuthorizationRead> {
  return readApprovalAuthorization({ ...input, chain: APPROVAL_BASE }, client);
}
