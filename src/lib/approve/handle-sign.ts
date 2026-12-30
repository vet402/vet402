import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type * as schema from "@/lib/db/schema";

type Db = NodePgDatabase<typeof schema>;
import type { ChallengeAccept } from "@/lib/observatory/x402-payer";
import { verifyEip3009Nonce, verifySecretSha256 } from "./secrets";
import { approveWithSignature, getApprovalForPayer } from "./store";
import { getAddress } from "viem";
import { approvalAuthorizationRanOut, canonicalUsdcSignature, parseApprovalSignBody, verifyApprovalSignature } from "./verify-signature";
import type { UsdcAnswer, UsdcAnswerReader } from "./usdc-accepts";
import { approvalChainFor } from "./networks";
import { withDeadline } from "@/lib/util/deadline";
import { checkApprovalWallet, type ApprovalCodeReader } from "./wallet-code";

export type ApprovalSignDeps = {
  /** 署名した財布のコードを、行の網で読む（表に無い委任先とコントラクトの財布を止める）。 */
  readWalletCode: ApprovalCodeReader;
  /** 委任のある財布の署名を、行の網の USDC が受けるかを聞く。渡し忘れたら「聞けなかった」と同じに扱う（通さない）。 */
  readUsdcAnswer?: UsdcAnswerReader;
};

const USDC_ANSWER_BUDGET_MS = 6_000;

/** 確かめている間に別の買い物の承認が入り続けた時に、書き直す回数の上限。超えたら止める。 */
const WRITE_TRIES = 3;

const OTHER_CHAIN_STOP = { status: 409, code: "other_chain_approval_live" };

const USDC_STOP: Record<Exclude<UsdcAnswer, "accepted">, { status: number; code: string }> = {
  short: { status: 422, code: "insufficient_usdc" },
  refused: { status: 422, code: "signature_refused_by_usdc" },
  unreadable: { status: 503, code: "signature_check_unavailable" },
};

export async function handleApprovalSign(
  db: Db,
  id: string,
  body: unknown,
  deps: ApprovalSignDeps,
): Promise<{ status: number; code: string }> {
  const parsed = parseApprovalSignBody(body);
  if (parsed === "invalid_body") return { status: 400, code: "invalid_body" };

  const found = await getApprovalForPayer(db, id, parsed.authorization.from);
  if (!found) return { status: 404, code: "not_found" };
  const { row, otherChain } = found;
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
  const chain = approvalChainFor(row.network);
  if (!ok || !signature || !chain) return { status: 400, code: "signature_mismatch" };

  // 同じ財布が、同じ買い物を別の網で承認済み。その署名がまだ使えるので、2本目を作らない。
  if (otherChain.live) return OTHER_CHAIN_STOP;

  // 画面は署名の前に同じ確認をする（wallet-check）。ここは画面を通らない POST への最後の関門。
  // 読めないときも止める（理由は wallet-code.ts）。
  const wallet = await checkApprovalWallet(parsed.authorization.from, deps.readWalletCode, chain);
  if (!wallet.ok) {
    return { status: wallet.code === "wallet_code_unreadable" ? 503 : 422, code: wallet.code };
  }

  // 標準のクライアントと同じ書き方で渡す（アドレスは EIP-55、署名は USDC が受ける形）。署名の対象の値は変わらない。
  const authorization = { ...parsed.authorization, from: getAddress(parsed.authorization.from), to: getAddress(parsed.authorization.to) };

  if (wallet.delegated) {
    const answer = deps.readUsdcAnswer
      ? await withDeadline(deps.readUsdcAnswer(authorization, signature, chain), USDC_ANSWER_BUDGET_MS, "approval_usdc_answer").catch(() => "unreadable" as const)
      : "unreadable";
    if (answer !== "accepted") return USDC_STOP[answer];
    // 聞いている間に委任が替わっていたら、その答えは今の財布の物ではない。もう一度コードを読む。
    const still = await checkApprovalWallet(authorization.from, deps.readWalletCode, chain);
    if (!still.ok) return { status: still.code === "wallet_code_unreadable" ? 503 : 422, code: still.code };
  }

  const accepted = row.accepted as ChallengeAccept;
  const resource = row.resource as Record<string, unknown> | null | undefined;
  let { differentIds } = otherChain;
  for (let tries = 1; ; tries++) {
    const result = await approveWithSignature(
      db,
      id,
      { signature, authorization },
      { listingUrl: row.listingUrl, method: row.method, network: row.network, differentIds },
      accepted,
      row.x402Version as 1 | 2,
      resource,
    );
    if (result === "ok") break;
    // 行がまだ開いているのに書けなかったなら、上の読みの後に別の網の承認が入った。読むのは、書けなかった時だけ。
    const again = await getApprovalForPayer(db, id, authorization.from);
    if (again?.row.status !== "pending") return { status: 409, code: "not_pending" };
    // 同じ買い物なら止める。別の買い物の承認だったなら、それを外してもう一度書く。
    if (again.otherChain.live || tries >= WRITE_TRIES) return OTHER_CHAIN_STOP;
    differentIds = again.otherChain.differentIds;
  }
  return { status: 200, code: "approved" };
}