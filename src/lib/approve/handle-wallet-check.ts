import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type * as schema from "@/lib/db/schema";
import { verifySecretSha256 } from "./secrets";
import { withDeadline } from "@/lib/util/deadline";
import { approvalChainForAsset, type ApprovalChain } from "./networks";
import { getApprovalForPayer } from "./store";
import { parseApprovalActionBody } from "./verify-signature";
import { checkApprovalWallet, type ApprovalCodeReader } from "./wallet-code";

type Db = NodePgDatabase<typeof schema>;

const ADDR = /^0x[0-9a-fA-F]{40}$/;

export type ApprovalWalletCheckResult = {
  status: number;
  code: string;
  reason?: string;
  /** サーバーの時刻（秒）。画面は端末の時計ではなくこれで validAfter と validBefore を作る。 */
  server_time?: number;
  /** この依頼の額に USDC の残高が足りるか。読めなければ null（止めない）。 */
  funded?: boolean | null;
};

/** 残高の読みに使ってよい時間。読めなくても署名は止めない。 */
const BALANCE_BUDGET_MS = 3_000;

/**
 * 承認ページが署名を求める前に呼ぶ（J2 #7）。財布のコードを行の網で読み、EOA か、
 * 表にある委任先（known-delegates.ts）に委任した財布のときだけ 200 を返す。
 * 承認の行が pending で、行の action_token を持つ画面からだけ受ける（どのアドレスでも読める RPC の窓にしない）。
 */
export async function handleApprovalWalletCheck(
  db: Db,
  id: string,
  body: unknown,
  deps: { readWalletCode: ApprovalCodeReader; readUsdcBalance?: (address: string, chain: ApprovalChain) => Promise<bigint> },
): Promise<ApprovalWalletCheckResult> {
  const action = parseApprovalActionBody(body);
  if (action === "invalid_body") return { status: 400, code: "invalid_body" };
  const address = (body as Record<string, unknown>).address;
  if (typeof address !== "string" || !ADDR.test(address)) return { status: 400, code: "invalid_body" };

  const found = await getApprovalForPayer(db, id, address);
  if (!found) return { status: 404, code: "not_found" };
  const { row } = found;
  if (!verifySecretSha256(action.action_token, row.actionTokenSha256)) return { status: 403, code: "forbidden" };
  if (row.status !== "pending") return { status: 409, code: "not_pending" };
  const chain = approvalChainForAsset(row);
  // 表に無い網の行を、Base の財布の確認で通さない。
  if (!chain) return { status: 503, code: "unavailable" };
  // 同じ財布が、同じ買い物を別の網で承認済み。その署名がまだ使えるので、署名を求めない。
  if (found.otherChain === "live") return { status: 409, code: "other_chain_approval_live" };

  const funded = deps.readUsdcBalance
    ? withDeadline(deps.readUsdcBalance(address, chain), BALANCE_BUDGET_MS, "approval_balance")
        .then((units) => units >= BigInt(row.amount))
        .catch(() => null)
    : Promise.resolve(null);
  const wallet = await checkApprovalWallet(address, deps.readWalletCode, chain);
  if (wallet.ok) {
    return { status: 200, code: wallet.delegated ? "eip7702_known_delegate" : "eoa", funded: await funded, server_time: Math.floor(Date.now() / 1000) };
  }
  return {
    status: wallet.code === "wallet_code_unreadable" ? 503 : 422,
    code: wallet.code,
    reason: wallet.reason,
  };
}
