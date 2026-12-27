/**
 * Register EIP-3009 nonces for tool calls that paid with `holdUntilAcknowledged`, and clear them once
 * stdio has finished writing the JSON-RPC response.
 */
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import type { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { RequestId } from "@modelcontextprotocol/sdk/types.js";
import type { SafePayJournal } from "@vet402/sdk";
import { loadAcknowledgeSdk } from "./sdk-can-hold.js";
import { writeAnswerTextSnapshot } from "./paid-content.js";

export function paymentNonceFromPayIfTrusted(result: { nonce?: unknown; signed?: boolean }): string | null {
  return typeof result.nonce === "string" && result.nonce.length > 0 ? result.nonce : null;
}

export type McpToolAckExtras = {
  signal: AbortSignal;
  requestId: RequestId;
};

export type AnswerAckPersistFields = {
  savedPath?: string | null;
  answerPreview?: string | null;
  paidContentDir?: string | null;
};

export type PaymentAckRegistration = {
  nonce: string;
  paymentJournal?: SafePayJournal | null;
  /** Runtime ledger from @vet402/sdk (may predate acknowledgeAnswer until packages align). */
  spendLedger?: { acknowledgeAnswer?(input: { nonce: string }): Promise<boolean> } | null;
} & AnswerAckPersistFields;

type PendingAck = PaymentAckRegistration;

const pendingByRequestId = new Map<string, PendingAck>();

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

export function answerAckPersistFieldsFromResponse(
  response: unknown,
  paidContentDir: string | undefined,
): AnswerAckPersistFields {
  const row =
    response !== null && typeof response === "object"
      ? (response as { saved_to?: unknown; body_preview?: unknown })
      : null;
  return {
    savedPath: typeof row?.saved_to === "string" ? row.saved_to : null,
    answerPreview: typeof row?.body_preview === "string" ? row.body_preview : null,
    paidContentDir: paidContentDir ?? null,
  };
}

async function resolveSavedPath(input: AnswerAckPersistFields): Promise<string | null> {
  if (typeof input.savedPath === "string" && input.savedPath.length > 0) return input.savedPath;
  if (typeof input.answerPreview !== "string" || input.answerPreview.length === 0) return null;
  const dir = typeof input.paidContentDir === "string" && input.paidContentDir.length > 0 ? input.paidContentDir : undefined;
  return writeAnswerTextSnapshot(input.answerPreview, dir === undefined ? {} : { dir });
}

/** Register (or on abort, persist saved answer path) after a paying tool built its payload. */
export async function planPaymentAckAfterTool(
  extra: McpToolAckExtras,
  input: {
    nonce: string | null;
    paid: boolean;
    paymentJournal?: SafePayJournal | null;
    spendLedger?: PaymentAckRegistration["spendLedger"];
  } & AnswerAckPersistFields,
): Promise<void> {
  if (extra.signal.aborted) {
    dropPaymentAck(extra.requestId);
    if (input.nonce !== null && input.paid) {
      const path = await resolveSavedPath(input);
      if (path !== null) {
        await recordSavedAnswerPath({
          nonce: input.nonce,
          path,
          paymentJournal: input.paymentJournal,
          spendLedger: input.spendLedger,
        });
      }
    }
    return;
  }
  if (input.nonce !== null && input.paid) {
    registerPaymentAck(extra.requestId, {
      nonce: input.nonce,
      paymentJournal: input.paymentJournal,
      spendLedger: input.spendLedger,
      savedPath: input.savedPath,
      answerPreview: input.answerPreview,
      paidContentDir: input.paidContentDir,
    });
    const onAbort = wireAbortBeforeSend(extra, {
      nonce: input.nonce,
      paymentJournal: input.paymentJournal,
      spendLedger: input.spendLedger,
      savedPath: input.savedPath,
      answerPreview: input.answerPreview,
      paidContentDir: input.paidContentDir,
    });
    if (extra.signal.aborted) await onAbort();
  }
}

function wireAbortBeforeSend(
  extra: McpToolAckExtras,
  input: {
    nonce: string;
    paymentJournal?: SafePayJournal | null;
    spendLedger?: PaymentAckRegistration["spendLedger"];
  } & AnswerAckPersistFields,
): () => Promise<void> {
  const key = idKey(extra.requestId);
  const onAbort = async () => {
    const reg = pendingByRequestId.get(key);
    if (reg === undefined) return;
    pendingByRequestId.delete(key);
    const path = await resolveSavedPath(input);
    if (path !== null) {
      await recordSavedAnswerPath({
        nonce: input.nonce,
        path,
        paymentJournal: input.paymentJournal,
        spendLedger: input.spendLedger,
      });
    }
  };
  extra.signal.addEventListener(
    "abort",
    () => {
      void onAbort();
    },
    { once: true },
  );
  return onAbort;
}

export function registerPaymentAck(requestId: RequestId, registration: PaymentAckRegistration): void {
  if (registration.nonce.trim() === "") return;
  pendingByRequestId.set(idKey(requestId), { ...registration });
}

export function dropPaymentAck(requestId: RequestId): void {
  const key = idKey(requestId);
  pendingByRequestId.delete(key);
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
    const rpcId = responseId(message);
    const key = rpcId === undefined ? undefined : idKey(rpcId);
    const reg = key === undefined ? undefined : pendingByRequestId.get(key);
    let endClearing: () => void = () => {};
    if (reg !== undefined) {
      try {
        const sdk = (await import("@vet402/sdk")) as { beginAnswerAckClearing?: () => () => void };
        endClearing = typeof sdk.beginAnswerAckClearing === "function" ? sdk.beginAnswerAckClearing() : () => {};
      } catch {
        endClearing = () => {};
      }
    }
    try {
      await send(message);
      if (reg === undefined || key === undefined) return;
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
    } catch (err) {
      if (reg !== undefined) {
        const path = await resolveSavedPath(reg);
        if (path !== null) {
          await recordSavedAnswerPath({
            nonce: reg.nonce,
            path,
            paymentJournal: reg.paymentJournal,
            spendLedger: reg.spendLedger,
          });
        }
      }
      throw err;
    } finally {
      endClearing();
    }
  };
}