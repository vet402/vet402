import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type * as schema from "@/lib/db/schema";

type Db = NodePgDatabase<typeof schema>;
import type { ChallengeAccept } from "@/lib/observatory/x402-payer";
import { verifyEip3009Nonce, verifySecretSha256 } from "./secrets";
import { approveWithSignature, getApprovalById } from "./store";
import { getAddress } from "viem";
import { approvalAuthorizationRanOut, canonicalUsdcSignature, parseApprovalSignBody, verifyApprovalSignature } from "./verify-signature";
import { checkApprovalWallet, type WalletCodeReader } from "./wallet-code";

export type ApprovalSignDeps = {
  /** 署名した財布のコードを Base で読む（EIP-7702 の委任・コントラクトの財布を止める）。 */
  readWalletCode: WalletCodeReader;
};

export async function handleApprovalSign(
  db: Db,
  id: string,
  body: unknown,
  deps: ApprovalSignDeps,
): Promise<{ status: number; code: string }> {
  const parsed = parseApprovalSignBody(body);
  if (parsed === "invalid_body") return { status: 400, code: "invalid_body" };

  const row = await getApprovalById(db, id);
  if (!row) return { status: 404, code: "not_found" };
  if (row.status === "expired") return { status: 410, code: "expired" };
  if (row.status === "rejected") return { status: 409, code: "rejected" };
  if (row.status === "approved") return { status: 409, code: "already_approved" };
  if (row.status !== "pending") return { status: 409, code: "not_pending" };

  if (!verifySecretSha256(parsed.action_token, row.actionTokenSha256)) {
    return { status: 403, code: "forbidden" };
  }
  if (!verifyEip3009Nonce(parsed.authorization.nonce, row.eip3009Nonce)) {
    return { status: 400, code: "nonce_mismatch" };
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (approvalAuthorizationRanOut(parsed.authorization, nowSec)) return { status: 400, code: "authorization_expired" };
  const ok = await verifyApprovalSignature(
    { network: row.network, asset: row.asset, amount: row.amount, payTo: row.payTo },
    parsed,
    nowSec,
  );
  const signature = canonicalUsdcSignature(parsed.signature);
  if (!ok || !signature) return { status: 400, code: "signature_mismatch" };

  // 画面は署名の前に同じ確認をする（wallet-check）。ここは画面を通らない POST への最後の関門。
  // 読めないときも止める（理由は wallet-code.ts）。
  const wallet = await checkApprovalWallet(parsed.authorization.from, deps.readWalletCode);
  if (!wallet.ok) {
    return { status: wallet.code === "wallet_code_unreadable" ? 503 : 422, code: wallet.code };
  }

  const accepted = row.accepted as ChallengeAccept;
  const resource = row.resource as Record<string, unknown> | null | undefined;
  const result = await approveWithSignature(
    db,
    id,
    // 標準のクライアントと同じ書き方で渡す（アドレスは EIP-55、署名は USDC が受ける形）。署名の対象の値は変わらない。
    {
      signature,
      authorization: {
        ...parsed.authorization,
        from: getAddress(parsed.authorization.from),
        to: getAddress(parsed.authorization.to),
      },
    },
    row.listingUrl,
    accepted,
    row.x402Version as 1 | 2,
    resource,
  );
  if (result === "gone") return { status: 409, code: "not_pending" };
  return { status: 200, code: "approved" };
}