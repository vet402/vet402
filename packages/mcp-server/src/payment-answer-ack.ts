/**
 * Register EIP-3009 nonces for tool calls that paid with `holdUntilAcknowledged`, and clear them once
 * stdio has finished writing the JSON-RPC response.
 */
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import type { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { RequestId } from "@modelcontextprotocol/sdk/types.js";
import type { SafePayJournal } from "@vet402/sdk";
import { loadAcknowledgeSdk } from "./sdk-can-hold.js";

export function paymentNonceFromPayIfTrusted(result: { nonce?: unknown; signed?: boolean }): string | null {
  return typeof result.nonce === "string" && result.nonce.length > 0 ? result.nonce : null;
}

export type McpToolAckExtras = {
  signal: AbortSignal;
  requestId: RequestId;
};

export type PaymentAckRegistration = {
  nonce: string;
  paymentJournal?: SafePayJournal | null;
  /** Runtime ledger from @vet402/sdk (may predate acknowledgeAnswer until packages align). */
  spendLedger?: { acknowledgeAnswer?(input: { nonce: string }): Promise<boolean> } | null;
};

const pendingByRequestId = new Map<string, PaymentAckRegistration>();

function idKey(id: RequestId): string {
  return typeof id === "string" ? id : String(id);
}

async function recordSavedAnswerPath(input: {
  nonce: string;
  path: string;
  paymentJournal?: SafePayJournal | null;
  spendLedger?: PaymentAckRegistration["spendLedger"];
}): Promise<void> {
  const sdk = await loadAcknowledgeSdk();
  if (sdk === null) return;
  try {
    await sdk.recordAnswerSavedPath({
      nonce: input.nonce,
      path: input.path,
      paymentJournal: input.paymentJournal,
      spendLedger: input.spendLedger as never,
    });
  } catch {
    /* leave answerPending set */
  }
}

/** Register (or on abort, persist saved answer path) after a paying tool built its payload. */
export async function planPaymentAckAfterTool(
  extra: McpToolAckExtras,
  input: {
    nonce: string | null;
    paid: boolean;
    savedPath?: string | null;
    paymentJournal?: SafePayJournal | null;
    spendLedger?: PaymentAckRegistration["spendLedger"];
  },
): Promise<void> {
  if (extra.signal.aborted) {
    dropPaymentAck(extra.requestId);
    if (
      input.nonce !== null &&
      input.paid &&
      typeof input.savedPath === "string" &&
      input.savedPath.length > 0
    ) {
      await recordSavedAnswerPath({
        nonce: input.nonce,
        path: input.savedPath,
        paymentJournal: input.paymentJournal,
        spendLedger: input.spendLedger,
      });
    }
    return;
  }
  if (input.nonce !== null && input.paid) {
    registerPaymentAck(extra.requestId, {
      nonce: input.nonce,
      paymentJournal: input.paymentJournal,
      spendLedger: input.spendLedger,
    });
  }
}

export function registerPaymentAck(requestId: RequestId, registration: PaymentAckRegistration): void {
  if (registration.nonce.trim() === "") return;
  pendingByRequestId.set(idKey(requestId), registration);
}

export function dropPaymentAck(requestId: RequestId): void {
  pendingByRequestId.delete(idKey(requestId));
}

function responseId(message: JSONRPCMessage): RequestId | undefined {
  if (typeof message !== "object" || message === null || !("id" in message)) return undefined;
  const id = (message as { id?: RequestId }).id;
  return id === undefined ? undefined : id;
}

/** Patch `transport.send` so acknowledged payments clear `answerPending` after the response is written. */
export function installPaymentAckOnStdioTransport(transport: StdioServerTransport): void {
  const send = transport.send.bind(transport);
  transport.send = async (message: JSONRPCMessage) => {
    await send(message);
    const rpcId = responseId(message);
    if (rpcId === undefined) return;
    const key = idKey(rpcId);
    const reg = pendingByRequestId.get(key);
    if (reg === undefined) return;
    pendingByRequestId.delete(key);
    const sdk = await loadAcknowledgeSdk();
    if (sdk === null) return;
    try {
      await sdk.acknowledgePayment({
        nonce: reg.nonce,
        paymentJournal: reg.paymentJournal,
        spendLedger: reg.spendLedger as never,
      });
    } catch {
      // A failed ack leaves answerPending set, which blocks repeat payment on the safe side.
    }
  };
}