import { type RpcCaller } from "../safe-pay-journal.js";
import type { ReadPayment } from "./pay-forecast.js";
/**
 * Reads what became of the authorization in one journal record. Everything is read at one final block, which is named
 * by its number. Null means not known: a used authorization whose transfer is not found is never told as unpaid.
 */
export declare function paymentReader({ rpc, nowMs }: {
    rpc: RpcCaller;
    nowMs: () => number;
}): ReadPayment;
