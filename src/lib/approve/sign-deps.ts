// 署名の route が使う、本番の読み手。行の網を最後まで渡す（渡し忘れると、Celo の署名を Base の USDC に聞く）。
import type { ApprovalSignDeps } from "./handle-sign";
import { readUsdcAnswer } from "./usdc-accepts";
import { readApprovalWalletCode } from "./wallet-code";

export const approvalSignDeps = {
  readWalletCode: readApprovalWalletCode,
  readUsdcAnswer: (authorization, signature, chain) => readUsdcAnswer(authorization, signature, { chain }),
} satisfies ApprovalSignDeps;
