// ============================================================
// 承認払いの財布の形を、署名の前に確かめる（J2 #7・2026-12-22）。
//
// 承認払いは EOA の ECDSA 署名（EIP-3009 TransferWithAuthorization）だけを扱う（verify-signature.ts は ecrecover だけ）。
// EIP-7702 で委任された EOA（コードが 0xef0100 + 20 バイト）は、鍵の持ち主のほかに委任先のコードも財布を動かせる。
// 鍵が漏れた財布に掃き出し用の委任が付いている例もあるので、人が署名する前に止めて理由を返す。
// コントラクトの財布（Safe など）は ECDSA で検証できず、署名しても signature_mismatch で落ちるだけなので、先に止める。
// 実測 2026-12-23（独立点検・Base USDC への eth_call）: コードのあるアドレスの署名は、USDC が ERC-1271 で委任先の
// isValidSignature に聞いて決める。MetaMask の標準の委任先 0x63c0…E32B は持ち主の鍵の署名を認めて通り、
// ERC-1271 の無い委任先と、コードの無い委任先は "invalid signature" で落ちる。
// だから委任のある財布では、持ち主の署名が正しくても払えるかは委任先しだい。
// 通すのは known-delegates.ts の表にある委任先だけ（オーナー承認 2026-12-23 13:28）。表に無い委任先は今までどおり止める。
// 表の委任先でも、署名の後に本物の USDC へ聞き、通らなければヘッダを作らない（usdc-accepts.ts）。
//
// 読めないとき（RPC の失敗・時間切れ）は止める側に倒す。
// 理由: 止めても人はもう一度押せば済むが、通すと委任の付いた財布の署名を渡すことになり、渡した署名は取り消せない。
//
// お金の流れ（誰に・いくら・どのチェーン）は変えない。止める方向だけ。
// ============================================================
import { getAddress, type Address } from "viem";
import { approvalClientOnItsChain } from "./chain-client";
import { isKnownDelegate } from "./known-delegates";
import { APPROVAL_BASE, type ApprovalChain } from "./networks";

/** EIP-7702 の委任の印（0xef0100 の後に委任先の 20 バイト）。 */
export const EIP7702_DELEGATION_PREFIX = "0xef0100";
const EIP7702_DESIGNATOR_HEX_LEN = 2 + (3 + 20) * 2;

/** 委任先のアドレス。委任でなければ null。 */
export function delegateOf(code: string): Address | null {
  return classifyWalletCode(code) === "eip7702_delegated" ? getAddress(`0x${code.slice(EIP7702_DELEGATION_PREFIX.length)}`) : null;
}

export type WalletCodeKind = "eoa" | "eip7702_delegated" | "contract";

export type WalletCodeReader = (address: Address) => Promise<string | undefined | null>;
/** chain は承認の行の網。別の網のコードを読むと、この網では委任のある財布を EOA と呼びうる。 */
export type ApprovalCodeReader = (address: Address, chain: ApprovalChain) => Promise<string | undefined | null>;

export type ApprovalWalletCheck =
  /** delegated は、表にある委任先に委任している財布。署名の後に USDC へ聞く（handle-sign.ts）。 */
  | { ok: true; delegated: boolean }
  | { ok: false; code: "eip7702_delegated_wallet" | "contract_wallet" | "wallet_code_unreadable"; reason: string };

export const WALLET_CHECK_REASON = {
  eip7702_delegated_wallet:
    "This wallet has an EIP-7702 delegation to a contract that is not on vet402's list, so vet402 stops before signing. MetaMask's own smart account contract is on the list. Use a wallet with that one or without a delegation.",
  contract_wallet:
    "This address is a smart contract wallet. Payment approval takes a plain EOA signature only, so vet402 stops before signing.",
  wallet_code_unreadable:
    "vet402 could not read this wallet's code on Base, so it stops before signing. Try again in a minute.",
} as const;

/** undefined は viem が "0x"（コード無し）を変換した値。null は RPC の result: null で、読めなかった扱い（呼び手が先に止める）。 */
export function classifyWalletCode(code: string | undefined): WalletCodeKind {
  if (code === undefined) return "eoa";
  const c = code.toLowerCase();
  if (c === "" || c === "0x") return "eoa";
  if (c.startsWith(EIP7702_DELEGATION_PREFIX) && c.length === EIP7702_DESIGNATOR_HEX_LEN) return "eip7702_delegated";
  return "contract";
}

/** 止めた理由の文。Base は上の文のまま。Celo の表は空なので、「MetaMask の委任先は表にある」と言わない。 */
function stopped(code: keyof typeof WALLET_CHECK_REASON, chain: ApprovalChain): Extract<ApprovalWalletCheck, { ok: false }> {
  if (chain.caip2 === APPROVAL_BASE.caip2) return { ok: false, code, reason: WALLET_CHECK_REASON[code] };
  const reason = {
    eip7702_delegated_wallet: `This wallet has an EIP-7702 delegation on ${chain.label}. vet402 has no delegation contract on its list for ${chain.label}, so it stops before signing. Use a wallet without a delegation on ${chain.label}.`,
    contract_wallet: WALLET_CHECK_REASON.contract_wallet,
    wallet_code_unreadable: `vet402 could not read this wallet's code on ${chain.label}, so it stops before signing. Try again in a minute.`,
  }[code];
  return { ok: false, code, reason };
}

/** chain を省いたら Base。承認の行を扱う呼び手は、行の網を必ず渡す。 */
export async function checkApprovalWallet(address: string, readCode: ApprovalCodeReader, chain: ApprovalChain = APPROVAL_BASE): Promise<ApprovalWalletCheck> {
  let addr: Address;
  try {
    addr = getAddress(address);
  } catch {
    return stopped("wallet_code_unreadable", chain);
  }
  let code: string | undefined | null;
  try {
    code = await readCode(addr, chain);
  } catch {
    return stopped("wallet_code_unreadable", chain);
  }
  // RPC の result: null は「コードが無い」ではなく「読めなかった」。EOA と呼ばずに止める。
  if (code === null || (code !== undefined && !/^0x[0-9a-fA-F]*$/.test(code))) {
    return stopped("wallet_code_unreadable", chain);
  }
  const kind = classifyWalletCode(code);
  if (kind === "eoa") return { ok: true, delegated: false };
  const delegate = delegateOf(code ?? "");
  if (delegate && isKnownDelegate(delegate, chain)) return { ok: true, delegated: true };
  if (kind === "eip7702_delegated") {
    return stopped("eip7702_delegated_wallet", chain);
  }
  return stopped("contract_wallet", chain);
}

/** 本番の読み手: 行の網の RPC で eth_getCode（latest）。 */
export const readApprovalWalletCode: ApprovalCodeReader = async (address, chain) => {
  return (await approvalClientOnItsChain(chain)).getCode({ address, blockTag: "latest" });
};

/** Base に決めた形（src/lib/x402/next-step.ts が使う）。 */
export const readBaseWalletCode: WalletCodeReader = (address) => readApprovalWalletCode(address, APPROVAL_BASE);
