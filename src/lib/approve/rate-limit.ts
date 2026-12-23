import { ipCounterKey } from "@/lib/decision/lookup-caller";
import { hashIp } from "@/lib/observatory/record-subscriptions";

export const APPROVE_REQUEST_PER_MIN = 10;
/** MCP の get_payment_approval。ヘッダを渡した後の呼び出しで Base を 1 回につき 3 回読む。 */
export const APPROVE_GET_PER_MIN = 30;
/** 承認ページの sign・reject・wallet-check が同じ枠を分ける。 */
export const APPROVE_SIGN_PER_MIN = 30;

export function approveRequestRateLimitKey(ip: string): string {
  return `approve_request:${hashIp(ipCounterKey(ip))}`;
}

export function approveSignRateLimitKey(ip: string): string {
  return `approve_sign:${hashIp(ipCounterKey(ip))}`;
}