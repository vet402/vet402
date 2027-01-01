// ============================================================
// /request と /inv/<id>/pay の画面の中身（財布への頼み方と、答えの読み方）。DB もサーバーの鍵も使わない。
// ============================================================
import { getAddress, sha256, toBytes, type Hex } from "viem";
import { readBodyCappedDetailed } from "@/lib/net/read-capped";
import { ethSignTypedDataV4, walletErrorKind, walletErrorText, type EthProvider } from "@/lib/wallet/eip1193";
import { exactUsdc, usdcAtomic } from "./amount";
import { INVOICE_CHAINS } from "./chains";
import { paymentRequestMessage } from "./create-message";

/** 画面に出した、払う条件。署名を頼む前に、その時の 402 と 1 つずつ比べる。 */
export type PayTerms = { network: string; payTo: string; amountAtomic: string };
type Accept = { network: string; payTo: string; amount: string; asset: string; maxTimeoutSeconds: number; extra: { name: string; version: string } };
export type Quote = { accept: Accept; resource: unknown };

const decode = (b64: string): unknown => JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))));
const encode = (v: unknown): string => btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(v))));

/** PAYMENT-REQUIRED が画面の条件と同じ時だけ返す。網の契約と名前は、こちらの表と比べる。 */
export function matchingQuote(header: string | null, shown: PayTerms): Quote | null {
  try {
    const doc = decode(header!) as { x402Version: number; resource: unknown; accepts: (Accept & { scheme: string })[] };
    const a = doc.accepts[0]!;
    const chain = INVOICE_CHAINS[shown.network]!;
    const same =
      doc.x402Version === 2 &&
      a.scheme === "exact" &&
      a.network === shown.network &&
      a.amount === shown.amountAtomic &&
      a.payTo.toLowerCase() === shown.payTo.toLowerCase() &&
      a.asset.toLowerCase() === chain.usdc &&
      a.extra.name === chain.usdcName &&
      a.extra.version === "2" &&
      Number.isInteger(a.maxTimeoutSeconds) &&
      a.maxTimeoutSeconds > 0;
    return same ? { accept: a, resource: doc.resource } : null;
  } catch {
    return null;
  }
}

/** 財布に EIP-3009 の署名を頼み、PAYMENT-SIGNATURE の値にする。nowSec はサーバーの時計。 */
export async function signPayment(eth: EthProvider, account: string, quote: Quote, nowSec: number): Promise<string> {
  const { accept, resource } = quote;
  const nonce = `0x${[...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
  const authorization = {
    from: getAddress(account),
    to: getAddress(accept.payTo),
    value: accept.amount,
    validAfter: "0",
    validBefore: String(nowSec + accept.maxTimeoutSeconds),
    nonce,
  };
  const signature = await ethSignTypedDataV4(eth, authorization.from, {
    types: {
      EIP712Domain: [
        { name: "name", type: "string" },
        { name: "version", type: "string" },
        { name: "chainId", type: "uint256" },
        { name: "verifyingContract", type: "address" },
      ],
      TransferWithAuthorization: [
        { name: "from", type: "address" },
        { name: "to", type: "address" },
        { name: "value", type: "uint256" },
        { name: "validAfter", type: "uint256" },
        { name: "validBefore", type: "uint256" },
        { name: "nonce", type: "bytes32" },
      ],
    },
    primaryType: "TransferWithAuthorization",
    domain: {
      ...accept.extra,
      chainId: INVOICE_CHAINS[accept.network]!.chainId,
      verifyingContract: getAddress(accept.asset),
    },
    message: authorization,
  });
  return encode({ x402Version: 2, resource, accepted: accept, payload: { signature, authorization } });
}

/** サーバーの Date。画面の機械の時計が狂っていても、署名の期限は合う。 */
export const serverNowSec = (res: Response): number => {
  const ms = Date.parse(res.headers.get("date") ?? "");
  return Math.floor((Number.isNaN(ms) ? Date.now() : ms) / 1000);
};

export type PayAnswer = { kind: "paid"; tx: string } | { kind: "refused"; message: string } | { kind: "unknown" };

/**
 * 署名を送った答え。払ったと言うのは領収書がある時だけ、払っていないと言うのは charged: false と書いてある時だけ。
 * 残りは全部「分からない」で、同じ署名をもう一度送って結果を読む（新しい署名は頼まない）。
 */
export async function readPayAnswer(res: Response): Promise<PayAnswer> {
  try {
    const receipt = res.status === 200 ? (decode(res.headers.get("PAYMENT-RESPONSE")!) as { success: unknown; transaction: unknown }) : null;
    if (receipt?.success === true && typeof receipt.transaction === "string") return { kind: "paid", tx: receipt.transaction };
    const body = await readJson(res);
    if (body.charged === false && res.status !== 503) return { kind: "refused", message: String(body.message) };
  } catch {
    // 読めない答えは「分からない」
  }
  return { kind: "unknown" };
}

async function readJson(res: Response): Promise<Record<string, unknown>> {
  const read = await readBodyCappedDetailed(res, 16_384);
  if (read.error) throw new Error("body_unreadable");
  return JSON.parse(read.text) as Record<string, unknown>;
}

export type RequestForm = { network: string; payTo: string; amount: string; days: number; note: string };
export type SignedRequest = Record<"network" | "pay_to" | "amount" | "expires_at" | "note" | "issued" | "signature", string>;

/** 受け取る人に署名を頼む文と、送る本文（署名の前）。額が読めなければ null。 */
export function requestToSign(form: RequestForm, nowMs: number): { message: string; body: Omit<SignedRequest, "signature"> } | null {
  const atomic = usdcAtomic(form.amount);
  if (atomic === null) return null;
  const utc = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
  const issued = utc(nowMs);
  const expiresAt = utc(nowMs + form.days * 86_400_000);
  const amount = exactUsdc(atomic);
  const noteSha256Hex = sha256(toBytes(form.note)).slice(2);
  return {
    message: paymentRequestMessage({ network: form.network, payTo: form.payTo, amountDisplay: amount, expiresAt, noteSha256Hex, issued }),
    body: { network: form.network, pay_to: form.payTo, amount, expires_at: expiresAt, note: form.note, issued },
  };
}

export type CreateAnswer = { kind: "created"; url: string } | { kind: "refused"; message: string } | { kind: "unknown" };

/** 同じ署名は同じ頁になるので、答えが無ければ同じ本文をもう一度送ってよい。 */
export async function sendRequest(body: SignedRequest, send: typeof fetch = fetch): Promise<CreateAnswer> {
  try {
    const res = await send("/api/v1/payment-requests", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const answer = await readJson(res);
    if (res.ok && typeof answer.url === "string") return { kind: "created", url: answer.url };
    if (res.status >= 400 && res.status < 500 && res.status !== 429) return { kind: "refused", message: String(answer.message) };
  } catch {
    // 届いたか分からない
  }
  return { kind: "unknown" };
}

export const NO_WALLET = "No browser wallet was found on this page. Open this page in a browser that has a wallet such as MetaMask.";

/** 財布が断った・開いたまま・失敗した時の文。what は「The connection」など。 */
export function walletProblem(error: unknown, what: string): string {
  const kind = walletErrorKind(error);
  if (kind === "refused") return `${what} was declined in the wallet.`;
  if (kind === "pending") return "The wallet already has a request open. Finish it in the wallet, then try again.";
  const raw = walletErrorText(error);
  return `${what} did not finish.${raw ? ` The wallet said: ${raw}` : ""}`;
}
