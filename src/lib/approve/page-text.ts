// 承認ページの文。止まった時は「何が起きたか」と「次に何を押すか」を1つずつ言う。符号だけを画面に出さない。
import { walletErrorKind, walletErrorText, type ChainSwitchResult } from "@/lib/wallet/eip1193";

/** 同じ店が Base にも載っている時だけ足す出口。載っていない店で出すと行き止まりになる。先に Reject しないと、AI は次の承認を頼めない。 */
const ASK_FOR_BASE = "press Reject and ask the agent for an approval on Base.";

/** 止まった時の文。chain は承認の行の網の名前（Base・Celo）。 */
const textFor = (chain: string, baseListed: boolean) => ({
  noWallet: "No browser wallet was found on this page. Open this page in a browser that has a wallet such as MetaMask, or inside the wallet app's own browser.",
  noAccount: "The wallet did not share an account. Press Connect again and pick one.",
  connectRefused: "The connection was declined in the wallet. Press Connect again to retry.",
  pending: "The wallet already has a request open. Open the wallet and finish it, then press the button again.",
  pickWallet: "This browser has more than one wallet. Pick the one to pay with.",
  checking: `Checking this account on ${chain}.`,
  inWallet: "Confirm in the wallet. If no window opened, click the wallet icon in the browser.",
  sending: "Sending the signature to vet402.",
  notFunded: `This account does not hold enough USDC on ${chain} for this payment. Add USDC on ${chain} and press Check again, or use another account.${baseListed ? ` If your USDC is on Base, ${ASK_FOR_BASE}` : ""}`,
  noPicker: "This wallet has no account picker for sites. Change the account in the wallet, then press Check again.",
  pickerRefused: "The account was not changed.",
  expired: "This approval has expired and nothing was paid. Ask the agent for a new approval.",
  approved: "Approved. The agent can now pick up the payment header and pay the seller once.",
  rejected: "Rejected. Nothing was signed.",
  rejectFailed: "The rejection did not go through. Reload this page to see the current status.",
  approvedSmartAccount: `This account is a MetaMask smart account. USDC on ${chain} accepts its signature, but a seller can have its own rule against accounts with code. If the seller refuses it, go back to the agent. It checks whether the payment was used before it asks you again.`,
  alreadyApproved: "This approval already has a signature, so nothing more is needed here. Go back to the agent. If it asks for a new approval, open the new link it gives you.",
  alreadyRejected: "This approval was rejected and nothing was paid. If you still want to pay, ask the agent for a new approval.",
  notOpen: "This approval is no longer open. Go back to the agent and ask for a new approval if you still want to pay.",
  statusUnclear: "unknown, reload this page",
  sendUnknown: "vet402 did not answer, so it is unclear whether the signature arrived. Reload this page to see the current status.",
});

export const APPROVE_TEXT = textFor("Base", false);

/** baseListed は、Base 以外の承認で、同じ店が Base にも載っている時だけ true。 */
export function approveText(chain: string, baseListed = false): typeof APPROVE_TEXT {
  return chain === "Base" ? APPROVE_TEXT : textFor(chain, baseListed);
}

/** 接続の失敗。利用者が断った時だけ「断った」と言う。 */
export function approveConnectErrorText(error: unknown): string {
  const kind = walletErrorKind(error);
  if (kind === "refused") return APPROVE_TEXT.connectRefused;
  if (kind === "pending") return APPROVE_TEXT.pending;
  const raw = walletErrorText(error);
  return `The wallet did not connect. Unlock the wallet and press Connect again.${raw ? ` The wallet said: ${raw}` : ""}`;
}

/** 切り替えが済まなかった時の1文。人に財布の設定を探させない。押すのはこのページのボタンだけ。 */
export function approveSwitchText(result: Extract<ChainSwitchResult, { ok: false }>, chain = "Base"): string {
  if (result.reason === "refused") {
    return `The switch to ${chain} was declined, so nothing was signed. Press the button to ask the wallet again.`;
  }
  if (result.reason === "pending") return APPROVE_TEXT.pending;
  return `The wallet did not move to ${chain}, so nothing was signed. Press the button to ask the wallet again. If it keeps failing, use another wallet.`;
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
export function approveServerText(code: string | undefined, chain = "Base", baseListed = false): string {
  switch (code) {
    case "other_chain_approval_live":
      // 網は2つだけなので、もう一方の名前は決まる。署名の後に止まった時も嘘にならない文にする。
      return `You already approved this purchase on ${chain === "Base" ? "Celo" : "Base"}, so nothing from this page was passed to the agent. Go back to the agent. It checks whether that payment was used.`;
    case "eip7702_delegated_wallet":
      if (chain !== "Base") {
        return `This account has an EIP-7702 delegation (a smart account) on ${chain}, and vet402 does not take those on ${chain} yet. Nothing was signed. Press Use another account${baseListed ? `, or ${ASK_FOR_BASE}` : "."}`;
      }
      return "This account cannot approve payments here. It has an EIP-7702 delegation to a contract that is not on vet402's list, so vet402 cannot tell whether the payment would go through. Press Use another account.";
    case "contract_wallet":
      return "This account cannot approve payments here. It is a smart contract wallet, and this payment needs a plain account signature. Press Use another account.";
    case "insufficient_usdc":
      return approveText(chain, baseListed).notFunded;
    case "signature_refused_by_usdc":
      return `vet402 asked USDC on ${chain} about this signature and USDC would refuse it, so vet402 did not pass it to the agent. Nothing was paid. Press Use another account.`;
    case "signature_check_unavailable":
      return `vet402 could not ask USDC on ${chain} about this signature just now, so it did not pass it to the agent. Nothing was paid. Press Approve payment again in a minute.`;
    case "wallet_code_unreadable":
      return `vet402 could not read this account on ${chain} just now, so it stops before signing. Press Check again in a minute.`;
    case "expired":
      return APPROVE_TEXT.expired;
    case "rejected":
      return APPROVE_TEXT.alreadyRejected;
    case "already_approved":
      return APPROVE_TEXT.alreadyApproved;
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

/** もう押しても通らない符号と、その時に Status に出す語。 */
export const APPROVE_CLOSED_STATUS: Readonly<Record<string, string | undefined>> = {
  expired: "expired",
  rejected: "rejected",
  already_approved: "approved",
  not_found: "not found",
};

/** 閉じたページを開き直した人への文。Status の語だけで終わらせず、次に何をするかを言う。 */
export function approveClosedText(status: string): string {
  if (status === "approved") return APPROVE_TEXT.alreadyApproved;
  if (status === "rejected") return APPROVE_TEXT.alreadyRejected;
  if (status === "expired") return APPROVE_TEXT.expired;
  return APPROVE_TEXT.notOpen;
}

/** /sign が返した時、この口座のままでは進めない符号。画面は口座を止め、Check again を出す。 */
export const APPROVE_ACCOUNT_STOP_CODES: ReadonlySet<string> = new Set([
  "eip7702_delegated_wallet",
  "contract_wallet",
  "wallet_code_unreadable",
  "insufficient_usdc",
  "signature_refused_by_usdc",
  "other_chain_approval_live",
]);

export function approveTimeLeft(remainingMs: number): string {
  const total = Math.max(0, Math.floor(remainingMs / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}
