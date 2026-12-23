// 承認ページの文。止まった時は「何が起きたか」と「次に何を押すか」を1つずつ言う。符号だけを画面に出さない。
import { walletErrorKind, walletErrorText, type ChainSwitchResult } from "@/lib/wallet/eip1193";

export const APPROVE_TEXT = {
  noWallet: "No browser wallet was found on this page. Open this page in a browser that has a wallet such as MetaMask, or inside the wallet app's own browser.",
  noAccount: "The wallet did not share an account. Press Connect wallet and pick one.",
  connectRefused: "The connection was declined in the wallet. Press Connect wallet to try again.",
  pending: "The wallet already has a request open. Open the wallet and finish it, then press the button again.",
  checking: "Checking this account on Base.",
  inWallet: "Confirm in the wallet. If no window opened, click the wallet icon in the browser.",
  sending: "Sending the signature to vet402.",
  notFunded: "This account does not hold enough USDC on Base for this payment. Add USDC on Base and press Check again, or use another account.",
  noPicker: "This wallet has no account picker for sites. Change the account in the wallet, then press Check again.",
  pickerRefused: "The account was not changed.",
  expired: "This approval has expired and nothing was paid. Ask the agent for a new approval.",
  approved: "Approved. The agent can now pick up the payment header and pay the seller once.",
  rejected: "Rejected. Nothing was signed.",
  rejectFailed: "The rejection did not go through. Reload this page to see the current status.",
  sendUnknown: "vet402 did not answer, so it is unclear whether the signature arrived. Reload this page to see the current status.",
} as const;

/** 接続の失敗。利用者が断った時だけ「断った」と言う。 */
export function approveConnectErrorText(error: unknown): string {
  const kind = walletErrorKind(error);
  if (kind === "refused") return APPROVE_TEXT.connectRefused;
  if (kind === "pending") return APPROVE_TEXT.pending;
  const raw = walletErrorText(error);
  return `The wallet did not connect. Unlock the wallet and press Connect wallet again.${raw ? ` The wallet said: ${raw}` : ""}`;
}

/** 切り替えが済まなかった時の1文。人に財布の設定を探させない。押すのはこのページのボタンだけ。 */
export function approveSwitchText(result: Extract<ChainSwitchResult, { ok: false }>): string {
  if (result.reason === "refused") {
    return "The switch to Base was declined, so nothing was signed. Press the button to ask the wallet again.";
  }
  if (result.reason === "pending") return APPROVE_TEXT.pending;
  return "The wallet did not move to Base, so nothing was signed. Press the button to ask the wallet again. If it keeps failing, use another wallet.";
}

/** 署名の窓が失敗した時。 */
export function approveSignErrorText(error: unknown): string {
  switch (walletErrorKind(error)) {
    case "refused":
      return "The signature was declined in the wallet, so nothing was paid. Press Approve payment to open it again, or press Reject.";
    case "pending":
      return APPROVE_TEXT.pending;
    case "unauthorized":
      return "The wallet no longer shares this account with this page. Press Use another account and pick it again.";
    case "wrong_chain":
      return "The wallet was still changing networks, so nothing was signed. Press Approve payment again.";
    default: {
      // 財布の生の文は、ここに無い失敗を人が調べられるように、1行・140字までで添える。
      const raw = walletErrorText(error);
      return `The wallet could not sign, so nothing was paid. Press Approve payment again or use another account.${raw ? ` The wallet said: ${raw}` : ""}`;
    }
  }
}

/** wallet-check と sign が返す符号ごとの文。 */
export function approveServerText(code: string | undefined): string {
  switch (code) {
    case "eip7702_delegated_wallet":
      return "This account cannot approve payments here. It has an EIP-7702 delegation, so code at another address can also move its funds. Press Use another account and pick one without a delegation.";
    case "contract_wallet":
      return "This account cannot approve payments here. It is a smart contract wallet, and this payment needs a plain account signature. Press Use another account.";
    case "wallet_code_unreadable":
      return "vet402 could not read this account on Base just now, so it stops before signing. Press Check again in a minute.";
    case "expired":
      return APPROVE_TEXT.expired;
    case "rejected":
      return "This approval was already rejected. Ask the agent for a new approval.";
    case "already_approved":
      return "This approval already has a signature, so nothing more is needed here. The agent can pick up the payment header.";
    case "not_pending":
      return "This approval is no longer open. Reload this page to see its status.";
    case "not_found":
      return "This approval was not found. Ask the agent for a new approval.";
    case "forbidden":
      return "This page was opened again somewhere else, and only the newest one can approve. Reload this page and try again.";
    case "authorization_expired":
      return "The wallet window stayed open too long and that signature ran out. Nothing was paid. Press Approve payment again.";
    case "signature_mismatch":
      return "The signature does not match this account and payment, so vet402 did not accept it. Nothing was paid. Press Use another account, pick the account again and approve once more.";
    case "rate_limited":
      return "Too many tries in a short time. Wait a minute, then try again.";
    case "unavailable":
      return "vet402 is busy just now. Wait a minute, then try again.";
    default:
      return `vet402 did not accept this (${code ?? "no answer"}). Nothing was paid. Reload this page and try again.`;
  }
}

/** もう押しても通らない符号。 */
export const APPROVE_CLOSED_CODES: ReadonlySet<string> = new Set(["expired", "rejected", "already_approved", "not_found"]);

export function approveTimeLeft(remainingMs: number): string {
  const total = Math.max(0, Math.floor(remainingMs / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}
