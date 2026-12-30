// ============================================================
// 署名済みの認可を、行の網の USDC が受けるかを、eth_call（読むだけの模擬）で聞く（2026-12-23）。送信はしない。
//
// 要る理由: コードのあるアドレスの署名は、USDC が ERC-1271 でそのコードに聞いて決める。サーバーの ECDSA の検査を通っても、
// 委任先が認めなければ払えない。だからヘッダを作る前に、本物の USDC に聞く。
// transferWithAuthorization は、時刻と nonce、署名、残高の順に見る。だから残高不足で落ちたら、署名は通っている。
// 標準の facilitator が 65 バイトの署名で呼ぶのと同じ v, r, s の形で聞く。
// ============================================================
import { decodeErrorResult, encodeFunctionData, parseAbi, parseSignature, type Hex } from "viem";
import type { Eip3009Authorization } from "@/lib/payments/core/identity";
import { approvalChainClient } from "./chain-client";
import { APPROVAL_BASE, type ApprovalChain } from "./networks";

/** accepted: 今払える。short: 署名は通るが残高が足りない。refused: USDC が断った。unreadable: 聞けなかった。 */
export type UsdcAnswer = "accepted" | "short" | "refused" | "unreadable";
export type UsdcAnswerReader = (authorization: Eip3009Authorization, signature: Hex, chain: ApprovalChain) => Promise<UsdcAnswer>;

const TRANSFER_ABI = parseAbi([
  "function transferWithAuthorization(address from, address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce, uint8 v, bytes32 r, bytes32 s)",
]);
const REASON_ABI = parseAbi(["error Error(string)"]);
/** 誰が出しても同じ結果になる呼び出しなので、鍵の無いアドレスから聞く。 */
const ANY_CALLER = "0x0000000000000000000000000000000000000001";

/** 契約が断った時の理由。通信の失敗や、読めない答えは null（「断られた」と「聞けなかった」を混ぜない）。 */
export function revertReason(error: unknown): string | null {
  let e: unknown = error;
  for (let depth = 0; e && typeof e === "object" && depth < 6; depth += 1) {
    const { data, message, details, cause } = e as { data?: unknown; message?: unknown; details?: unknown; cause?: unknown };
    if (typeof data === "string" && /^0x08c379a0[0-9a-f]+$/i.test(data)) {
      try {
        return String(decodeErrorResult({ abi: REASON_ABI, data: data as Hex }).args[0]);
      } catch {
        // 下の文から読む。
      }
    }
    for (const text of [details, message]) {
      const m = typeof text === "string" ? /execution reverted:?\s*([^\n]*)/i.exec(text) : null;
      if (m) return m[1]!.trim();
    }
    e = cause;
  }
  return null;
}

type RawRequest = (args: { method: "eth_call"; params: unknown[] }) => Promise<unknown>;

/** 本番の読み手。chain を省いたら Base。request と override は、試験と scripts/check-approval-on-base.ts だけが渡す。 */
export async function readUsdcAnswer(
  authorization: Eip3009Authorization,
  signature: Hex,
  opts: { chain?: ApprovalChain; request?: RawRequest; override?: Record<string, unknown> } = {},
): Promise<UsdcAnswer> {
  const chain = opts.chain ?? APPROVAL_BASE;
  const request = opts.request ?? (approvalChainClient(chain).request as RawRequest);
  const { r, s, yParity } = parseSignature(signature);
  const data = encodeFunctionData({
    abi: TRANSFER_ABI,
    functionName: "transferWithAuthorization",
    args: [
      authorization.from as Hex,
      authorization.to as Hex,
      BigInt(authorization.value),
      BigInt(authorization.validAfter),
      BigInt(authorization.validBefore),
      authorization.nonce as Hex,
      27 + yParity,
      r,
      s,
    ],
  });
  try {
    const out = await request({
      method: "eth_call",
      params: [{ from: ANY_CALLER, to: chain.usdc, data }, "latest", ...(opts.override ? [opts.override] : [])],
    });
    // この関数は何も返さないので、成功の答えは "0x" だけ。null などは「聞けなかった」。
    return out === "0x" ? "accepted" : "unreadable";
  } catch (error) {
    const reason = revertReason(error);
    if (reason === null) return "unreadable";
    return /transfer amount exceeds balance/i.test(reason) ? "short" : "refused";
  }
}
